import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema
} from '#shared/backend/backend-control-lane'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcCallOptions
} from '#shared/backend/backend-port-rpc'
import { BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD } from '#shared/backend/backend-document-ipc'
import { BrowserClientHostPlacementPreparationRequest } from '#shared/browser/client-hosting/browser-client-host-placement'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '#shared/backend/backend-runtime-contract'
import { OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL } from '#shared/window-ownership/window-ownership-contracts'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerBackendDesktopCoreCalls } from '../../backend/backend-desktop-core-ipc-registration'
import { createBackendDesktopCapabilities } from '../../backend-desktop/backend-desktop-capabilities'
import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import {
  installDaemonProvider,
  shutdownDaemon
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { IpcHandleListener } from '../lazy-ipc-group'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { Store } from '../../persistence/loading-store/store'
import { installBackendTrayAndQuit } from '../../startup/backend-tray-and-quit'
import {
  consumeQuitAndStopAllSessionsRequest,
  quitAfterRendererStoppedAllSessions,
  quitAndStopAllSessionsFromUserCommand
} from '../../startup/main-window/main-window-actions'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { registerClipboardHandlers } from '../../window/clipboard/clipboard-ipc-handlers'
import { createBackendWindowHostBridge } from '../../window/ownership/backend-window-host-bridge'
import { PATH_ACCESS_DENIED_MESSAGE } from '../../filesystem/access/filesystem-auth'
import {
  clientHostRouteIdentities,
  nextTabClientRouteIdentity,
  type ClientHostRouteIdentity
} from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import type * as RequestConnections from '../../runtime/environments/connections/runtime-environment-request-connections'
import { prepareRuntimeEnvironmentBrowserPlacement } from '../../runtime/environments/browser-hosting/prepare-browser-placement'
import { createBackendDesktopCoreCalls } from './backend-core-calls'
import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'
import { installBackendServerCalls } from './backend-server-calls'

const mocks = vi.hoisted(
  (): {
    handlers: Map<string, (...args: unknown[]) => unknown>
    wins: Map<number, { id: number; webContents: unknown }>
    ipc:
      | (EventEmitter & {
          handle: (ch: string, fn: (...args: unknown[]) => unknown) => void
          removeHandler: (ch: string) => void
        })
      | null
    userDataDir: string
    statusSnapshots: Map<string, { status?: { capabilities?: readonly string[] } | null }>
    showMessageBox: ReturnType<typeof vi.fn>
    appQuit: ReturnType<typeof vi.fn>
  } => ({
    handlers: new Map(),
    wins: new Map(),
    ipc: null,
    userDataDir: '',
    statusSnapshots: new Map(),
    showMessageBox: vi.fn(),
    appQuit: vi.fn()
  })
)

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  const ipc = Object.assign(new EE(), {
    handle: vi.fn((ch: string, fn: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(ch, fn)
    }),
    removeHandler: vi.fn((ch: string) => {
      mocks.handlers.delete(ch)
    })
  })
  mocks.ipc = ipc
  return {
    app: {
      getPath: () => mocks.userDataDir || tmpdir(),
      getAppPath: () => tmpdir(),
      isPackaged: false,
      on: vi.fn(),
      off: vi.fn(),
      quit: mocks.appQuit
    },
    BrowserWindow: {
      getAllWindows: () => [...mocks.wins.values()],
      fromWebContents: (wc: { id: number }) => mocks.wins.get(wc.id) ?? null,
      fromId: () => null
    },
    clipboard: {},
    dialog: { showMessageBox: mocks.showMessageBox },
    ipcMain: ipc,
    Menu: {},
    nativeImage: {},
    powerMonitor: Object.assign(new EE(), { isOnBatteryPower: () => false }),
    screen: { on: vi.fn(), off: vi.fn(), getAllDisplays: () => [] },
    shell: { trashItem: vi.fn() },
    webContents: { fromId: (id: number) => mocks.wins.get(id)?.webContents ?? null }
  }
})

vi.mock('../renderer-requests/main-renderer-sender-trust', () => ({
  isFullTrustRendererSender: () => true
}))

vi.mock(
  '../../runtime/environments/connections/runtime-environment-request-connections',
  async (importOriginal) => {
    const actual = await importOriginal<typeof RequestConnections>()
    return {
      ...actual,
      getRuntimeEnvironmentStatusSnapshot: (id: string) =>
        mocks.statusSnapshots.get(id) ?? actual.getRuntimeEnvironmentStatusSnapshot(id)
    }
  }
)

const nodePort = (port: MessageChannel['port1']): BackendPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage: (listener) => (port.on('message', listener), () => port.off('message', listener)),
  onClose: (listener) => (port.on('close', listener), () => port.off('close', listener)),
  close: () => port.close()
})

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

function createWorkspaceStore(workspaceDir: string): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Core calls use only this Store subset.
  return {
    getSettings: () => ({ workspaceDir }),
    onSettingsChanged: () => () => undefined,
    getRepos: () => [],
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getBots: () => [],
    getAutomationRuns: () => []
  } as unknown as Store
}

function registerWindow(id: number, key: string) {
  const sent: [string, unknown][] = []
  const wc = Object.assign(new EventEmitter(), {
    id,
    sent,
    send: (ch: string, payload: unknown) => sent.push([ch, payload]),
    isDestroyed: () => false
  })
  const win = Object.assign(new EventEmitter(), {
    id,
    webContents: wc,
    isDestroyed: () => false,
    isFocused: () => false
  })
  mocks.wins.set(id, win)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Window host bridge reads only this BrowserWindow subset.
  registerAppWindow(win as unknown as BrowserWindow, {
    kind: 'workspace',
    restore: 'window-list',
    windowKey: key
  })
  return wc
}

function createCoreCallsPair(
  store: Store,
  ensureStructuredAgentSessionHost: () => Promise<undefined> = async () => undefined
) {
  const coreIpc = createBackendCoreIpcHost()
  const disposeCoreCalls = registerBackendDesktopCoreCalls({
    registrar: coreIpc.registrar,
    store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture never requests terminal restoration.
    runtime: { parts: { chatHost: { ensureStructuredAgentSessionHost } } } as OrcaRuntimeService
  })
  const { port1, port2 } = new MessageChannel()
  let forwarderControl:
    | ((method: string, params: unknown, signal: AbortSignal) => Promise<unknown>)
    | undefined
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    createBackendDesktopCapabilities(null, undefined, (method, params, signal) => {
      if (!forwarderControl) {
        throw new Error('Runtime control handler is not registered.')
      }
      return forwarderControl(method, params, signal)
    }),
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendRpc = new BackendPortRpc(
    nodePort(port2),
    'backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal)
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendClient = {
    readRuntimeControl: mainRpc.call.bind(mainRpc),
    callRuntimeControl: (
      method: string,
      params: unknown,
      signal?: AbortSignal,
      options?: BackendPortRpcCallOptions
    ) => mainRpc.call(method, params, signal, options)
  }
  const forwarder = createBackendRuntimeForwarder(backendClient)
  forwarderControl = (method, params, signal) =>
    forwarder.handleRuntimeControl(method, params, signal)
  const coreCalls = createBackendDesktopCoreCalls(backendClient)
  return {
    backendClient,
    coreCalls,
    coreIpc,
    backendRpc,
    dispose() {
      forwarder.dispose()
      backendRpc.close()
      mainRpc.close()
      disposeCoreCalls()
      coreIpc.dispose()
    }
  }
}

let tempRoot: string

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(join(tmpdir(), 'orca-desktop-core-'))
  mocks.userDataDir = tempRoot
  mocks.handlers.clear()
  mocks.wins.clear()
  resetAppWindowRegistryForTests()
  setAppEnvironment({
    getPath: () => tempRoot,
    getAppPath: () => tempRoot,
    getVersion: () => '1.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  resetAppWindowRegistryForTests()
  mocks.wins.clear()
  mocks.handlers.clear()
  mocks.statusSnapshots.clear()
  clientHostRouteIdentities.clear()
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('desktop:core path authorization, attachments, and backend-death cancellation', () => {
  it('allows workspace paths, preserves exact denial text outside the workspace, blocks renderer lane, and fails closed when the backend dies', async () => {
    const workspaceDir = join(tempRoot, 'workspace')
    const outsideDir = join(tempRoot, 'outside')
    await fs.mkdir(workspaceDir, { recursive: true })
    await fs.mkdir(outsideDir, { recursive: true })
    const allowedFile = join(workspaceDir, 'note.txt')
    const outsideFile = join(outsideDir, 'secret.txt')
    await fs.writeFile(allowedFile, 'ok', 'utf8')
    await fs.writeFile(outsideFile, 'no', 'utf8')

    // Renderer-forwarded runtime-ipc.invoke must never reach main-only desktop:core.
    expect(
      BackendRuntimeCoreIpcInvokeParamsSchema.safeParse({
        channel: BACKEND_DESKTOP_CORE_CHANNEL,
        senderId: 1,
        args: [{ call: 'authorizeLocalPath', args: { path: allowedFile } }]
      }).success
    ).toBe(false)

    const pair = createCoreCallsPair(createWorkspaceStore(workspaceDir))
    try {
      const authorized = await pair.coreCalls.authorizeLocalPath(allowedFile)
      expect(authorized).toBe(await fs.realpath(allowedFile))

      await expect(pair.coreCalls.authorizeLocalPath(outsideFile)).rejects.toThrow(
        PATH_ACCESS_DENIED_MESSAGE
      )

      pair.backendRpc.close()
      await expect(pair.coreCalls.authorizeLocalPath(allowedFile)).rejects.toThrow(/disconnected/i)
    } finally {
      pair.dispose()
    }
  })

  it('stores chat attachments (including long names), falls back when no chat store is open, and rejects when the backend is lost', async () => {
    const workspaceDir = join(tempRoot, 'workspace')
    const attachmentsDir = join(tempRoot, 'attachments')
    await fs.mkdir(workspaceDir, { recursive: true })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(attachmentsDir, { hasSession: () => true })
    )

    const pair = createCoreCallsPair(createWorkspaceStore(workspaceDir))
    try {
      const payload = Buffer.from('long pasted text payload', 'utf8')
      const longName = `${'a'.repeat(600)}.txt`
      const savedPath = await pair.coreCalls.storeLocalChatAttachment(longName, payload)
      expect(savedPath).not.toBeNull()
      expect(await fs.readFile(savedPath!, 'utf8')).toBe('long pasted text payload')
    } finally {
      pair.dispose()
    }

    // No chat store (journal failed to open): image paste falls back to paste folder, long text throws the normal error, lost backend still rejects.
    setAgentSessionAttachmentStore(null)
    const noStorePair = createCoreCallsPair(createWorkspaceStore(workspaceDir), async () => {
      throw new Error('journal cannot open')
    })
    try {
      const clipboardHandlers = new Map<string, IpcHandleListener>()
      registerClipboardHandlers(
        (path) => noStorePair.coreCalls.authorizeLocalPath(path),
        {
          localChatAttachmentStore: async () => ({
            storeFile: (name, bytes) => noStorePair.coreCalls.storeLocalChatAttachment(name, bytes)
          })
        },
        { handle: (ch, fn) => void clipboardHandlers.set(ch, fn) }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Sender trust is mocked in this unit test.
      const fakeEvent = { sender: {} } as unknown as Parameters<IpcHandleListener>[0]

      const fallbackImage = await clipboardHandlers.get('clipboard:saveImageAsTempFile')!(
        fakeEvent,
        { png: ONE_PIXEL_PNG, fileName: 'n.png', forNativeChatDraft: true, forStructuredChat: true }
      )
      expect(typeof fallbackImage).toBe('string')
      expect(String(fallbackImage)).toContain('native-chat-pastes')
      expect((await fs.stat(String(fallbackImage))).size).toBeGreaterThan(0)

      await expect(
        clipboardHandlers.get('clipboard:savePastedTextAsFile')!(fakeEvent, { text: 'hello' })
      ).rejects.toThrow('The chat attachment store is not ready.')

      noStorePair.backendRpc.close()
      await expect(
        clipboardHandlers.get('clipboard:saveImageAsTempFile')!(fakeEvent, {
          png: ONE_PIXEL_PNG,
          fileName: 'n.png',
          forNativeChatDraft: true,
          forStructuredChat: true
        })
      ).rejects.toThrow(/disconnected/i)
      await expect(
        clipboardHandlers.get('clipboard:savePastedTextAsFile')!(fakeEvent, { text: 'hello' })
      ).rejects.toThrow(/disconnected/i)
    } finally {
      noStorePair.dispose()
    }
  })

  it('aborts both waiting and already-replied source windows on the real bridge when the backend dies mid-handover', async () => {
    const workspaceDir = join(tempRoot, 'workspace')
    await fs.mkdir(workspaceDir, { recursive: true })
    const pair = createCoreCallsPair(createWorkspaceStore(workspaceDir))
    const bridge = createBackendWindowHostBridge({
      backend: pair.backendClient,
      nativeSettings: null,
      isQuitting: () => false
    })
    try {
      const winA = registerWindow(101, 'A')
      const winB = registerWindow(102, 'B')
      const aborted = (wc: typeof winA) =>
        wc.sent.flatMap(([ch, p]) =>
          ch === 'ownership:releaseAborted' &&
          typeof p === 'object' &&
          p !== null &&
          'transferId' in p &&
          typeof p.transferId === 'string'
            ? [p.transferId]
            : []
        )

      const req = (windowKey: string, transferId: string) =>
        pair.backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
          op: 'window',
          action: {
            type: 'release',
            windowKey,
            request: { transferId, workspaces: ['local|ws-1'] },
            timeoutMs: 60_000
          }
        })

      const releaseA = req('A', 'tx-a')
      const releaseB = req('B', 'tx-b').catch(() => 'lost')
      await vi.waitFor(() => {
        expect(winA.sent.some(([ch]) => ch === 'ownership:release')).toBe(true)
        expect(winB.sent.some(([ch]) => ch === 'ownership:release')).toBe(true)
      })

      // Window A finishes its release reply; window B is still waiting when the backend dies.
      mocks.ipc?.emit('ownership:released', { sender: winA }, { transferId: 'tx-a', heldInput: {} })
      await releaseA

      pair.backendRpc.close()
      await expect(releaseB).resolves.toBe('lost')
      await vi.waitFor(() => expect(aborted(winB)).toEqual(['tx-b']))

      bridge.onBackendConnectionChanged(false)
      expect(aborted(winA)).toEqual(['tx-a'])

      // A late release reply from B carrying held input must settle as rejected.
      mocks.ipc?.emit(
        'ownership:released',
        { sender: winB },
        {
          transferId: 'tx-b',
          heldInput: { 'pty-1': [{ data: 'x', inputKind: 'driving', ackId: 'ack-1' }] }
        }
      )
      await vi.waitFor(() =>
        expect(winB.sent).toContainEqual([
          OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
          { ackId: 'ack-1', accepted: false }
        ])
      )
    } finally {
      bridge.dispose()
      pair.dispose()
    }
  })

  it('binds Quit Completely to the backend that was confirmed across replacement and loss', async () => {
    const prevOwner = process.env.ORCA_DESKTOP_CORE_OWNER
    process.env.ORCA_DESKTOP_CORE_OWNER = 'backend'
    mocks.showMessageBox.mockReset()
    mocks.appQuit.mockReset()
    const pair = createCoreCallsPair(createWorkspaceStore(tempRoot))
    const connection: {
      connected: boolean
      unavailable: boolean
      phase: 'ready'
      incarnation: string | null
    } = {
      connected: true,
      unavailable: false,
      phase: 'ready',
      incarnation: 'inc-1'
    }
    const trayAndQuit = installBackendTrayAndQuit({
      backend: { ...pair.backendClient, getConnectionState: () => ({ ...connection }) },
      nativeSettings: createDetachedNativeSettingsProjection(tempRoot),
      hangWatchdog: null
    })
    // Empty daemon inventory proves a lost backend is treated as "cannot", never "nothing to stop".
    const emptyAdapter = {
      protocolVersion: 1,
      listSessions: async () => [],
      hasRetiredForIdle: () => false,
      disconnectOnly: async () => {},
      dispose: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stop-all reads only these adapter members.
    installDaemonProvider(null, emptyAdapter as unknown as DaemonPtyAdapter)

    const sent: [string, unknown][] = []
    const mainWc = Object.assign(new EventEmitter(), {
      id: 201,
      sent,
      send: (ch: string, payload?: unknown) => sent.push([ch, payload]),
      isDestroyed: () => false,
      isLoadingMainFrame: () => false
    })
    const mainWin = Object.assign(new EventEmitter(), {
      id: 201,
      webContents: mainWc,
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
      isFocused: () => true,
      show: vi.fn(),
      focus: vi.fn(),
      restore: vi.fn()
    })
    mocks.wins.set(201, mainWin)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main window actions read only this BrowserWindow subset.
    registerAppWindow(mainWin as unknown as BrowserWindow, { kind: 'main', restore: 'window-list' })

    try {
      mocks.showMessageBox
        .mockImplementationOnce(async () => {
          connection.incarnation = 'inc-2'
          return { response: 0 }
        })
        .mockResolvedValueOnce({ response: 0 })
      quitAndStopAllSessionsFromUserCommand()
      await vi.waitFor(() => expect(mocks.showMessageBox).toHaveBeenCalledTimes(2))
      expect(consumeQuitAndStopAllSessionsRequest(mainWc.id)).toBe(false)
      expect(sent).toEqual([])

      mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
      quitAndStopAllSessionsFromUserCommand()
      await vi.waitFor(() =>
        expect(sent.some(([ch]) => ch === 'ui:quitAndStopAllSessions')).toBe(true)
      )
      // Replacement during preload must deliver the stale owner once, never authorize the new one.
      connection.incarnation = 'inc-3'
      expect(consumeQuitAndStopAllSessionsRequest(mainWc.id)).toEqual({
        backendIncarnation: 'inc-2'
      })
      expect(consumeQuitAndStopAllSessionsRequest(mainWc.id)).toBe(false)
      await expect(quitAfterRendererStoppedAllSessions(mainWc.id, 'inc-2')).resolves.toBe(false)
      expect(mocks.appQuit).not.toHaveBeenCalled()

      sent.length = 0
      mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
      quitAndStopAllSessionsFromUserCommand()
      await vi.waitFor(() => expect(sent.length).toBe(1))
      expect(consumeQuitAndStopAllSessionsRequest(mainWc.id)).toEqual({
        backendIncarnation: 'inc-3'
      })
      connection.connected = false
      connection.incarnation = null
      pair.backendRpc.close()

      await expect(quitAfterRendererStoppedAllSessions(mainWc.id, 'inc-3')).resolves.toBe(false)
      expect(mocks.appQuit).not.toHaveBeenCalled()

      mocks.showMessageBox.mockClear()
      sent.length = 0
      mocks.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
      quitAndStopAllSessionsFromUserCommand()
      await vi.waitFor(() => expect(mocks.showMessageBox).toHaveBeenCalledTimes(1))
      const secondDialog: unknown = mocks.showMessageBox.mock.calls[0]?.at(-1)
      expect(secondDialog).toMatchObject({ type: 'info' })
      expect(sent).toEqual([])
      expect(mocks.appQuit).not.toHaveBeenCalled()
    } finally {
      trayAndQuit.dispose()
      pair.dispose()
      await shutdownDaemon('release-after-uninstall')
      if (prevOwner === undefined) {
        delete process.env.ORCA_DESKTOP_CORE_OWNER
      } else {
        process.env.ORCA_DESKTOP_CORE_OWNER = prevOwner
      }
    }
  })

  it('treats Settings next-tab placement as server when local hosting is off and an unanswered host can stream', async () => {
    const pair = createCoreCallsPair(createWorkspaceStore(tempRoot))
    let enabled = false
    const envId = 'env-offline'
    const staleJar: ClientHostRouteIdentity = {
      orcaProfileId: 'profile',
      storageScope: 'scope',
      authorityConnectionIdentity: 'auth',
      pairingAuthorityConnectionIdentity: 'pairing',
      legacyAuthorityConnectionIdentity: 'legacy',
      executionHostIdentity: 'exec',
      legacyExecutionHostIdentity: 'legacy-exec'
    }
    clientHostRouteIdentities.set(envId, staleJar)
    mocks.statusSnapshots.set(envId, {
      status: { capabilities: [BROWSER_SCREENCAST_RUNTIME_CAPABILITY] }
    })
    pair.coreIpc.registrar.handle(
      'runtimeEnvironments:prepareBrowserClientHostPlacement',
      async (_event, input: unknown) =>
        prepareRuntimeEnvironmentBrowserPlacement(
          tempRoot,
          { ...BrowserClientHostPlacementPreparationRequest.parse(input), enabled },
          async () => {
            throw new Error('unused')
          }
        )
    )
    installBackendServerCalls(pair.backendClient, async () => null)
    try {
      await expect(nextTabClientRouteIdentity(envId)).resolves.toBeNull()
      enabled = true
      await expect(nextTabClientRouteIdentity(envId)).resolves.toBe(staleJar)
    } finally {
      pair.dispose()
    }
  })
})

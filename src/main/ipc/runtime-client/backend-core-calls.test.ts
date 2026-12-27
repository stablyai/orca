import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema
} from '../../../shared/backend/backend-control-lane'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcCallOptions
} from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL } from '../../../shared/window-ownership/window-ownership-contracts'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerBackendDesktopCoreCalls } from '../../backend/backend-desktop-core-ipc-registration'
import { createBackendDesktopCapabilities } from '../../backend-desktop/backend-desktop-capabilities'
import type { IpcHandleListener } from '../lazy-ipc-group'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { Store } from '../../persistence/loading-store/store'
import {
  loadNoWslMoves,
  MOVED_REPO_PATH,
  seedRecordedWslMove
} from '../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { wslMoveJournalDirectory } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { loadWslMoveFence } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { lastKnownWslMappedDrives } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { createStoreShellCorePort } from '../shell/shell-core-port'
import { resolveExternalTerminalDirectory } from '../../workspaces/authorized-roots/external-terminal-directory'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { registerClipboardHandlers } from '../../window/clipboard/clipboard-ipc-handlers'
import { createBackendWindowHostBridge } from '../../window/ownership/backend-window-host-bridge'
import { PATH_ACCESS_DENIED_MESSAGE } from '../../filesystem/access/filesystem-auth'
import { createBackendDesktopCoreCalls } from './backend-core-calls'
import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'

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
  } => ({
    handlers: new Map(),
    wins: new Map(),
    ipc: null,
    userDataDir: ''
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
      off: vi.fn()
    },
    BrowserWindow: {
      getAllWindows: () => [...mocks.wins.values()],
      fromWebContents: (wc: { id: number }) => mocks.wins.get(wc.id) ?? null,
      fromId: () => null
    },
    clipboard: {},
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Authorization reads only these Store accessors.
  return {
    getSettings: () => ({ workspaceDir }),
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
    runtime: { ensureStructuredAgentSessionHost }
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
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendClient = {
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
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('desktop:core path authorization, attachments, and backend-death cancellation', () => {
  it('checks both project and cwd at terminal launch when the WSL move journal is unreadable', async () => {
    const journal = wslMoveJournalDirectory(tempRoot)
    await fs.mkdir(journal)
    await fs.writeFile(join(journal, 'corrupt.json'), '{')
    const local = 'C:/work/project'
    const store = Object.assign(createWorkspaceStore(tempRoot), {
      getRepo: (id: string) => ({ path: id === 'project' ? local : MOVED_REPO_PATH })
    })
    const core = createStoreShellCorePort(store)
    const previous = lastKnownWslMappedDrives.get('C')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      lastKnownWslMappedDrives.set('C', { share: null, at: 0 })
      loadWslMoveFence(tempRoot)
      expect(core.canLaunchExternalTerminal?.('project::C:/work/project', local)).toBe(true)
      expect(core.canLaunchExternalTerminal?.('wsl::C:/work/project', local)).toBe(false)
      expect(core.canLaunchExternalTerminal?.('project::C:/work/project', MOVED_REPO_PATH)).toBe(
        false
      )
    } finally {
      warn.mockRestore()
      if (previous) {
        lastKnownWslMappedDrives.set('C', previous)
      } else {
        lastKnownWslMappedDrives.delete('C')
      }
      loadNoWslMoves()()
    }
  })

  it('only resolves registered local workspace directories for an external terminal', async () => {
    const directory = join(tempRoot, "Alice's workspace")
    const file = join(tempRoot, 'note.txt')
    await fs.mkdir(directory)
    await fs.writeFile(file, 'note')
    const repos = [
      { id: 'project', kind: 'folder', path: directory },
      { id: 'remote', kind: 'folder', path: directory, connectionId: 'ssh' },
      { id: 'file', kind: 'folder', path: file }
    ]
    const store = Object.assign(createWorkspaceStore(tempRoot), {
      getRepos: () => repos,
      getRepoForHost: (id: string) => repos.find((repo) => repo.id === id),
      peekWorktreeMetaForHost: () => undefined
    })
    const pair = createCoreCallsPair(store)
    try {
      const resolve = pair.coreCalls.resolveExternalTerminalDirectory
      expect(await resolve(`project::${directory}`)).toBe(directory)
      expect(await resolve(`project::${tempRoot}`)).toBeNull()
      expect(await resolve(`remote::${directory}`)).toBeNull()
      expect(await resolve(`file::${file}`)).toBeNull()
    } finally {
      pair.dispose()
    }

    const pending = resolveExternalTerminalDirectory(store, `project::${directory}`)
    const move = await seedRecordedWslMove({
      kind: 'repo',
      id: 'project',
      displayName: 'project',
      path: directory,
      distro: 'Ubuntu'
    })
    try {
      expect(await pending).toBeNull()
    } finally {
      move.cleanup()
    }
  })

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
})

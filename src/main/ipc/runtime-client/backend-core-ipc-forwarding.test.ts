import type * as Owner from '../../../shared/backend/desktop-core-owner-switch'
import type * as AppWindowRouting from '../../window/app-window-routing'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  ipcHandles,
  ipcOnListeners,
  browserWindows,
  webContentsById,
  trashItem,
  openExternal,
  sendToAllFullWindows,
  sendToMainWindow,
  ipcRendererListeners,
  ipcRendererInvoke
} = vi.hoisted(() => {
  const windows: {
    isDestroyed: () => boolean
    webContents: { send: ReturnType<typeof vi.fn> }
  }[] = []
  return {
    ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    ipcOnListeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
    browserWindows: windows,
    webContentsById: new Map<
      number,
      { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
    >(),
    trashItem: vi.fn(async (_path: string) => {}),
    openExternal: vi.fn(async (_url: string) => {}),
    sendToAllFullWindows: vi.fn(),
    sendToMainWindow: vi.fn(),
    ipcRendererListeners: new Map<string, (...args: unknown[]) => void>(),
    ipcRendererInvoke: vi.fn<(channel: string, args: unknown) => Promise<unknown>>()
  }
})

vi.mock('../../../shared/backend/desktop-core-owner-switch', async (importOriginal) => ({
  ...(await importOriginal<typeof Owner>()),
  ORCA_DESKTOP_CORE_OWNER: 'backend',
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
}))

vi.mock('../../window/app-window-routing', async (importOriginal) => ({
  ...(await importOriginal<typeof AppWindowRouting>()),
  sendToAllFullWindows,
  sendToMainWindow
}))

vi.mock('electron', () => ({
  ipcRenderer: {
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      ipcRendererListeners.set(channel, listener)
    },
    invoke: ipcRendererInvoke
  },
  ipcMain: {
    handle: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandles.set(channel, listener)
    }),
    on: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      ipcOnListeners.set(channel, listener)
    }),
    removeHandler: vi.fn((channel: string) => {
      ipcHandles.delete(channel)
    }),
    removeAllListeners: vi.fn((channel: string) => {
      ipcOnListeners.delete(channel)
    })
  },
  BrowserWindow: {
    fromWebContents: () => null,
    getAllWindows: () => browserWindows
  },
  webContents: {
    fromId: (id: number) => webContentsById.get(id) ?? null
  },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  shell: {
    trashItem,
    openExternal
  }
}))

import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL } from '#shared/agent-accounts/codex/codex-auth-errors'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { handleDesktopHostAction, routeBackendHostSend } from './backend-desktop-host-actions'

function createFakeSender(id: number, options?: { destroyed?: boolean; mainFrame?: object }) {
  const emitter = new EventEmitter()
  const mainFrame = options?.mainFrame ?? { id: `main-${id}` }
  let destroyed = options?.destroyed ?? false
  return {
    id,
    mainFrame,
    isDestroyed: () => destroyed,
    getType: () => 'window',
    getURL: () => 'file:///app/index.html',
    send: vi.fn(),
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    destroy() {
      destroyed = true
      emitter.emit('destroyed')
    }
  }
}

describe('backend core IPC forwarding and host', () => {
  beforeEach(() => {
    ipcHandles.clear()
    ipcOnListeners.clear()
    browserWindows.length = 0
    webContentsById.clear()
    trashItem.mockReset()
    trashItem.mockResolvedValue(undefined)
    openExternal.mockReset()
    openExternal.mockResolvedValue(undefined)
    sendToAllFullWindows.mockReset()
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
    vi.restoreAllMocks()
  })

  it('rejects channels outside the Row 7a allow-list on both schema and backend host', async () => {
    for (const forbidden of [
      'skills:list',
      'plugins:list',
      'sharedBotHosts:list',
      'agentStatus:unknownChannel'
    ]) {
      expect(
        BackendRuntimeCoreIpcInvokeParamsSchema.safeParse({
          channel: forbidden,
          args: [],
          senderId: 1
        }).success
      ).toBe(false)
    }

    expect(
      BackendRuntimeCoreIpcHostParamsSchema.safeParse({
        op: 'send',
        senderId: null,
        channel: 'sharedBotHosts:changed',
        args: []
      }).success
    ).toBe(false)

    const host = createBackendCoreIpcHost()
    await expect(
      host.invoke(
        // @ts-expect-error -- intentionally testing runtime rejection of non-allow-listed channel
        { channel: 'skills:list', args: [], senderId: 1 },
        new AbortController().signal
      )
    ).rejects.toThrow('not allow-listed')
    host.dispose()
  })

  it('refuses non-main-frame and destroyed senders in the main forwarder', async () => {
    const callRuntimeControl = vi.fn()
    const trackSender = vi.fn()
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender, getBackendIncarnation: () => 'runtime' }
    )
    forwarder.register()

    expect(ipcHandles.size).toBe(BACKEND_CORE_IPC_INVOKE_CHANNELS.length + 1)

    const sender = createFakeSender(7)
    const handler = ipcHandles.get('automations:snapshotWorkspaceName')!
    await expect(handler({ sender, senderFrame: { id: 'subframe' } })).rejects.toThrow(
      'current main frame'
    )

    sender.destroy()
    await expect(handler({ sender, senderFrame: sender.mainFrame })).rejects.toThrow(
      'current main frame'
    )

    expect(callRuntimeControl).not.toHaveBeenCalled()
    expect(trackSender).not.toHaveBeenCalled()
    forwarder.dispose()
    expect(ipcHandles.size).toBe(0)
  })

  it('does not abort any protected file write when its window closes or reloads right after', async () => {
    const protectedWrites = [
      'fs:writeFile',
      'fs:writeFileBytes',
      'fs:deletePath',
      'fs:createFile',
      'fs:createDir',
      'fs:rename',
      'fs:copy',
      'fs:importExternalPaths'
    ] as const
    const signals = new Map<string, AbortSignal>()
    const release = Promise.withResolvers<void>()
    const callRuntimeControl = vi.fn(
      async (_method: string, params: unknown, signal?: AbortSignal) => {
        const { channel } = BackendRuntimeCoreIpcInvokeParamsSchema.parse(params)
        signals.set(channel, signal!)
        await release.promise
        return { ok: true }
      }
    )
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    forwarder.register()
    const sender = createFakeSender(77)
    const event = { sender, senderFrame: sender.mainFrame }
    const calls = [
      ...protectedWrites.map((ch) => ipcHandles.get(ch)!(event, {})),
      ipcHandles.get('fs:readFile')!(event, { filePath: '/repo/a.ts' })
    ]
    sender.destroy()
    for (const ch of protectedWrites) {
      expect(signals.get(ch)?.aborted).toBe(false)
    }
    expect(signals.get('fs:readFile')?.aborted).toBe(true)
    release.resolve()
    await expect(Promise.all(calls)).resolves.toEqual(calls.map(() => ({ ok: true })))
    forwarder.dispose()
  })

  it('aborts waiting nativeChat:subscribe notifies when their window closes without cancelling agentStatus notifies', async () => {
    const release = Promise.withResolvers<void>()
    const waitSignals = new Map<string, AbortSignal | undefined>()
    const callRuntimeControl = vi.fn(
      async (
        _method: string,
        params: unknown,
        _signal?: AbortSignal,
        options?: { waitSignal?: AbortSignal }
      ) => {
        const channel =
          typeof params === 'object' && params !== null && 'channel' in params
            ? String(params.channel)
            : ''
        waitSignals.set(channel, options?.waitSignal)
        await release.promise
        return null
      }
    )
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    forwarder.register()
    const sender = createFakeSender(88)
    const event = { sender, senderFrame: sender.mainFrame }

    ipcOnListeners.get('nativeChat:subscribe')!(event, {
      subscriptionId: 'sub-1',
      agent: 'claude',
      sessionId: 'sess-1'
    })
    ipcOnListeners.get('agentStatus:drop')!(event, 'pane-1')

    expect(waitSignals.get('nativeChat:subscribe')?.aborted).toBe(false)
    expect(waitSignals.get('agentStatus:drop')).toBeUndefined()

    sender.destroy()
    expect(waitSignals.get('nativeChat:subscribe')?.aborted).toBe(true)

    release.resolve()
    await Promise.resolve()
    forwarder.dispose()
  })

  it('refuses workspacePorts:kill targeting Electron main without forwarding to the backend', async () => {
    const callRuntimeControl = vi.fn(async () => ({ ok: true }))
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    forwarder.register()
    const sender = createFakeSender(88)
    const event = { sender, senderFrame: sender.mainFrame }
    const killHandler = ipcHandles.get('workspacePorts:kill')!

    await expect(killHandler(event, { pid: process.pid, port: 9222 })).resolves.toEqual({
      ok: false,
      reason: 'Orca cannot stop its own process.',
      reasonCode: 'workspacePortCannotStopSelf'
    })
    expect(callRuntimeControl).not.toHaveBeenCalled()

    await expect(killHandler(event, { pid: process.pid + 1, port: 9222 })).resolves.toEqual({
      ok: true
    })
    expect(callRuntimeControl).toHaveBeenCalledTimes(1)
    forwarder.dispose()
  })

  it('restricts account/key calls and pending login URL pushes to full-trust Orca windows', async () => {
    const callRuntimeControl = vi.fn(async () => ({ accounts: [], activeAccountId: null }))
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    forwarder.register()

    const fullSender = createFakeSender(101)
    const companionSender = createFakeSender(102)
    const fakeWindow = (sender: ReturnType<typeof createFakeSender>) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: App window registry only reads id, webContents, and lifecycle hooks.
      ({
        id: sender.id,
        webContents: sender,
        isDestroyed: () => false,
        isFocused: () => false,
        on: vi.fn(),
        once: vi.fn()
      }) as unknown as Electron.BrowserWindow
    registerAppWindow(fakeWindow(fullSender), { kind: 'main', restore: 'none' })
    registerAppWindow(fakeWindow(companionSender), { kind: 'dashboard', restore: 'none' })

    const accountHandler = ipcHandles.get('claudeAccounts:list')!
    const keyHandler = ipcHandles.get('deepseekCredentials:saveApiKey')!
    await expect(
      accountHandler({ sender: companionSender, senderFrame: companionSender.mainFrame })
    ).rejects.toThrow('full Orca window')
    await expect(
      keyHandler({ sender: companionSender, senderFrame: companionSender.mainFrame }, 'secret')
    ).rejects.toThrow('full Orca window')
    expect(callRuntimeControl).not.toHaveBeenCalled()

    await expect(
      accountHandler({ sender: fullSender, senderFrame: fullSender.mainFrame })
    ).resolves.toEqual({ accounts: [], activeAccountId: null })
    expect(callRuntimeControl).toHaveBeenCalledTimes(1)

    const broadcastToWindows = vi.fn()
    routeBackendHostSend(
      {
        op: 'send',
        senderId: null,
        channel: CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL,
        args: ['https://auth.openai.com/oauth/authorize?state=secret-state']
      },
      {
        broadcastToWindows,
        noteAiVaultScanProgress: () => {},
        translatePRRefreshEvent: (raw) => raw
      }
    )
    expect(sendToAllFullWindows).toHaveBeenCalledWith(
      CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL,
      'https://auth.openai.com/oauth/authorize?state=secret-state'
    )
    expect(broadcastToWindows).not.toHaveBeenCalled()
    forwarder.dispose()
  })

  it('validates WSL sign-in links in main before calling openExternal and omits query params from warnings', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await handleDesktopHostAction({
      op: 'openAccountSignInLink',
      provider: 'codex',
      signInLink: 'https://evil.example/oauth?state=super-secret-token'
    })
    expect(openExternal).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.join(' ')).not.toContain('super-secret-token')

    const validCodexUrl = 'https://auth.openai.com/oauth/authorize?client_id=test'
    await handleDesktopHostAction({
      op: 'openAccountSignInLink',
      provider: 'codex',
      signInLink: validCodexUrl
    })
    expect(openExternal).toHaveBeenCalledWith(validCodexUrl)
  })

  it('restricts rate-limit calls and pushes to full/main windows and tracks per-window visibility', async () => {
    const { RATE_LIMIT_IPC_CHANNELS, RATE_LIMIT_UPDATE_CHANNEL, RATE_LIMIT_USAGE_UPDATE_CHANNEL } =
      await import('#shared/backend/backend-limits-ipc-channels')
    const { createBackendCoreIpcHost } = await import('../../backend/backend-core-ipc-host')
    const { createBackendStatusBarVisibility, registerBackendLimitsIpcHandlers } =
      await import('../../backend/backend-limits-ipc-registration')

    const callRuntimeControl = vi.fn(async () => ({ claude: null }))
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    forwarder.register()
    const fullSender = createFakeSender(201)
    const companionSender = createFakeSender(202)
    const fakeWindow = (sender: ReturnType<typeof createFakeSender>) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: App window registry only reads id, webContents, and lifecycle hooks.
      ({
        id: sender.id,
        webContents: sender,
        isDestroyed: () => false,
        isFocused: () => false,
        on: vi.fn(),
        once: vi.fn()
      }) as unknown as Electron.BrowserWindow
    registerAppWindow(fakeWindow(fullSender), { kind: 'main', restore: 'none' })
    registerAppWindow(fakeWindow(companionSender), { kind: 'dashboard', restore: 'none' })

    expect(RATE_LIMIT_IPC_CHANNELS).toHaveLength(20)
    await expect(
      ipcHandles.get('rateLimits:get')!({
        sender: companionSender,
        senderFrame: companionSender.mainFrame
      })
    ).rejects.toThrow('full Orca window')
    expect(callRuntimeControl).not.toHaveBeenCalled()
    await expect(
      ipcHandles.get('rateLimits:get')!({
        sender: fullSender,
        senderFrame: fullSender.mainFrame
      })
    ).resolves.toEqual({ claude: null })

    const broadcastToWindows = vi.fn()
    routeBackendHostSend(
      { op: 'send', senderId: null, channel: RATE_LIMIT_UPDATE_CHANNEL, args: [{ claude: null }] },
      { broadcastToWindows, noteAiVaultScanProgress: () => {}, translatePRRefreshEvent: (r) => r }
    )
    expect(sendToAllFullWindows).toHaveBeenCalledWith(RATE_LIMIT_UPDATE_CHANNEL, { claude: null })
    routeBackendHostSend(
      { op: 'send', senderId: 201, channel: RATE_LIMIT_USAGE_UPDATE_CHANNEL, args: [[]] },
      { broadcastToWindows, noteAiVaultScanProgress: () => {}, translatePRRefreshEvent: (r) => r }
    )
    expect(sendToMainWindow).toHaveBeenCalledWith(RATE_LIMIT_USAGE_UPDATE_CHANNEL, [])
    expect(broadcastToWindows).not.toHaveBeenCalled()
    forwarder.dispose()

    const statusBar = createBackendStatusBarVisibility()
    expect(statusBar.source.isAnyVisible(true)).toBe(true)
    expect(statusBar.source.isAnyVisible(false)).toBe(false)
    const statusChanges = vi.fn()
    statusBar.source.onChanged(statusChanges)

    const captured: {
      window: {
        isDestroyed(): boolean
        isVisible(): boolean
        isMinimized(): boolean
        isFocused(): boolean
        on(event: string, fn: () => void): void
        webContents: { send(channel: string, ...args: unknown[]): void }
      } | null
      publishState: ((state: unknown) => void) | null
    } = { window: null, publishState: null }
    const events: string[] = []
    const hostSend = vi.fn()
    const coreHost = createBackendCoreIpcHost()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test only exercises registration and visibility transitions with minimal stubs.
    const testOptions = {
      registrar: coreHost.registrar,
      store: { getSettings: () => ({}) },
      services: {
        accountServices: {
          codexAccounts: {},
          claudeAccounts: {},
          rateLimits: {
            attach: (
              win: NonNullable<typeof captured.window>,
              publish: NonNullable<typeof captured.publishState>
            ) => {
              captured.window = win
              captured.publishState = publish
              for (const ev of ['show', 'restore', 'focus', 'blur', 'hide', 'minimize', 'closed']) {
                win.on(ev, () => events.push(ev))
              }
            }
          }
        }
      },
      hostSend,
      applyStatusBarVisibility: statusBar.apply
    } as unknown as Parameters<typeof registerBackendLimitsIpcHandlers>[0]
    const dispose = registerBackendLimitsIpcHandlers(testOptions)

    coreHost.notify({
      channel: 'window:visibility',
      senderId: 0,
      args: [
        {
          live: true,
          visible: true,
          focused: true,
          battery: false,
          statusBarVisible: { whenMainVisible: true, whenMainHidden: true },
          windows: [
            {
              windowKey: 'main',
              kind: 'main',
              rendererId: 201,
              windowId: 1,
              crashed: false,
              focused: false,
              visible: false,
              minimized: false,
              loading: false
            },
            {
              windowKey: 'project-1',
              kind: 'project',
              rendererId: 203,
              windowId: 2,
              crashed: false,
              focused: true,
              visible: true,
              minimized: false,
              loading: false
            }
          ]
        }
      ]
    })

    expect(statusBar.source.isAnyVisible(false)).toBe(true)
    expect(statusChanges).toHaveBeenCalledTimes(1)
    expect(captured.window).not.toBeNull()
    expect(captured.window!.isVisible()).toBe(false)
    expect(captured.window!.isMinimized()).toBe(false)
    expect(captured.window!.isFocused()).toBe(false)

    captured.publishState?.({ claude: null })
    expect(hostSend).toHaveBeenCalledWith(null, RATE_LIMIT_UPDATE_CHANNEL, [{ claude: null }])
    captured.window!.webContents.send(RATE_LIMIT_USAGE_UPDATE_CHANNEL, [{ provider: 'claude' }])
    expect(hostSend).toHaveBeenCalledWith(201, RATE_LIMIT_USAGE_UPDATE_CHANNEL, [
      [{ provider: 'claude' }]
    ])

    // Show + focus main, then minimize, then close main.
    const notifyMain = (visible: boolean, minimized: boolean, focused: boolean) =>
      coreHost.notify({
        channel: 'window:visibility',
        senderId: 0,
        args: [
          {
            live: true,
            visible: true,
            focused,
            battery: false,
            windows: [
              {
                windowKey: 'main',
                kind: 'main',
                rendererId: 201,
                windowId: 1,
                crashed: false,
                focused,
                visible,
                minimized,
                loading: false
              }
            ]
          }
        ]
      })
    notifyMain(true, false, true)
    notifyMain(true, true, false)
    notifyMain(true, false, false)
    notifyMain(true, false, true)
    notifyMain(true, false, false)
    expect(events).toEqual(['show', 'minimize', 'restore', 'focus', 'blur'])

    dispose()
    expect(events).toEqual(['show', 'minimize', 'restore', 'focus', 'blur', 'closed'])
    expect(captured.window!.isDestroyed()).toBe(true)
    statusBar.dispose()
    coreHost.dispose()
  })
})

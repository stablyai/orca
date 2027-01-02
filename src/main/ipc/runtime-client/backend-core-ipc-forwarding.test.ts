import type { BackendPortRpcCallOptions } from '#shared/backend/backend-port-rpc'
import { isBackendOutcomeUnknown, orLostAnswer } from '#shared/backend/backend-document-ipc'
import type * as Owner from '../../../shared/backend/desktop-core-owner-switch'
import type * as AppWindowRouting from '../../window/app-window-routing'
import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  ipcHandles,
  ipcOnListeners,
  browserWindows,
  webContentsById,
  trashItem,
  openExternal,
  sendToAllFullWindows,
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
  sendToAllFullWindows
}))

const pasteboard = vi.hoisted(() => ({ text: '', count: 0 }))
vi.mock('../../emulator/simulator-host-clipboard', () => ({
  readHostChangeCount: async () => pasteboard.count
}))
vi.mock('../../startup/linux-display/current-linux-wayland-session', () => ({
  isCurrentLinuxWaylandSession: () => false
}))

vi.mock('electron', () => ({
  clipboard: {
    writeText(text: string) {
      pasteboard.text = text
      pasteboard.count++
    }
  },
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
import { registerBackendNativeChatIpcHandlers } from '../../backend/backend-native-chat-ipc-registration'
import { installBackendWindowBroadcast } from '../../backend/backend-window-broadcast'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { handleDesktopHostAction, routeBackendHostSend } from './backend-desktop-host-actions'

function createFakeSender(
  id: number,
  options?: { destroyed?: boolean; mainFrame?: object; registered?: boolean; type?: string }
) {
  const emitter = new EventEmitter()
  const mainFrame = options?.mainFrame ?? { id: `main-${id}` }
  let destroyed = options?.destroyed ?? false
  const sender = {
    id,
    mainFrame,
    isDestroyed: () => destroyed,
    getType: () => options?.type ?? 'window',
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
  if (options?.registered !== false) {
    const win = Object.assign(new EventEmitter(), {
      id,
      isDestroyed: () => destroyed,
      webContents: sender
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry reads only id, isDestroyed, once, and webContents.
    registerAppWindow(win as unknown as BrowserWindow, {
      kind: 'workspace',
      restore: 'none',
      windowKey: `win-${id}`
    })
  }
  return sender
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

  it('finds saved chats whether the window asks before or after the host restores', async () => {
    const chat = await createQueuedMessageTestRig()
    const core = createBackendCoreIpcHost()
    const changes: unknown[] = []
    const stop = installBackendWindowBroadcast((_sender, channel, args) => {
      if (channel === 'app:structuredAgentSessionsHeldChanged') {
        changes.push(args[0])
      }
    })
    const dispose = registerBackendNativeChatIpcHandlers(core)
    const read = () =>
      core.invoke(
        BackendRuntimeCoreIpcInvokeParamsSchema.parse({
          channel: 'app:holdsStructuredAgentSessions',
          args: [],
          senderId: 1
        }),
        new AbortController().signal
      )
    try {
      expect(await read()).toBe(false)
      setStructuredAgentSessionHost(chat.host)
      expect(changes).toEqual([false, true])
      expect(await read()).toBe(true)
    } finally {
      await dispose()
      stop()
      core.dispose()
      setStructuredAgentSessionHost(null)
      await chat.dispose()
    }
  })

  it('rejects channels outside the Row 7a allow-list on both schema and backend host', async () => {
    for (const forbidden of ['skills:list', 'agentStatus:unknownChannel']) {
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
        channel: 'sharedBotHosts:unknownChannel',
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
      { callRuntimeControl, readRuntimeControl: callRuntimeControl },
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
      { callRuntimeControl, readRuntimeControl: callRuntimeControl },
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

  it('marks a lost change by a field, which a Git hook printing the same words cannot reach', async () => {
    const replies: (() => Promise<unknown>)[] = []
    const callRuntimeControl = vi.fn(
      async (
        _method: string,
        _params: unknown,
        _signal?: AbortSignal,
        options?: BackendPortRpcCallOptions
      ) => {
        options!.dispatch!.sent = true
        return replies.shift()!()
      }
    )
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl, readRuntimeControl: callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    forwarder.register()
    const sender = createFakeSender(78)
    const call = (channel: string, args = {}) =>
      orLostAnswer(
        Promise.resolve(ipcHandles.get(channel)!({ sender, senderFrame: sender.mainFrame }, args))
      )
    const lost = () =>
      Promise.reject(new Error('Orca disconnected. Try again after it reconnects.'))
    for (const text of [
      'backend_outcome_unknown',
      'Orca restarted before it could confirm this. It may have been done.'
    ]) {
      const hook = { success: false, error: text }
      replies.push(
        () => Promise.resolve(hook),
        () => Promise.reject(new Error(text)),
        lost
      )
      await expect(call('git:commit')).resolves.toEqual(hook)
      expect(isBackendOutcomeUnknown(await call('git:push').catch((error) => error))).toBe(false)
      expect(isBackendOutcomeUnknown(await call('git:push').catch((error) => error))).toBe(true)
    }
    for (const channel of ['projects:setSecretBinding', 'projects:deleteSecretBinding']) {
      replies.push(lost)
      expect(isBackendOutcomeUnknown(await call(channel).catch((error) => error))).toBe(true)
    }
    // One channel both reads and changes: only the change may have been done.
    replies.push(lost, lost)
    await expect(call('git:continueRebase', { action: 'inspect' })).rejects.toThrow(
      'Orca disconnected.'
    )
    await expect(call('git:continueRebase', { action: 'continue' })).rejects.toThrow(
      'It may have been done.'
    )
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
      { callRuntimeControl, readRuntimeControl: callRuntimeControl },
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
      { callRuntimeControl, readRuntimeControl: callRuntimeControl },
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

  it('restricts account, key and rate-limit calls and pending login URL pushes to full-trust Orca windows', async () => {
    const callRuntimeControl = vi.fn(async () => ({ accounts: [], activeAccountId: null }))
    const forwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl, readRuntimeControl: callRuntimeControl },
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
    await expect(
      ipcHandles.get('rateLimits:get')!({
        sender: companionSender,
        senderFrame: companionSender.mainFrame
      })
    ).rejects.toThrow('full Orca window')
    await expect(
      ipcHandles.get('app:bunAotRuntime:remove')!({
        sender: companionSender,
        senderFrame: companionSender.mainFrame
      })
    ).rejects.toThrow('full Orca window')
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

  it('keeps a newer host copy queued ahead of a simulator write and reports only its own count', async () => {
    const { publishClipboardOperation } =
      await import('../../window/clipboard/clipboard-text-publisher')
    const gate = Promise.withResolvers<void>()
    pasteboard.count = 7
    const newer = publishClipboardOperation(0, async () => {
      await gate.promise
      pasteboard.text = 'newer'
      pasteboard.count++
    })
    const copy = (expectedChangeCount: number) =>
      handleDesktopHostAction({ op: 'deviceClipboard', text: 'simulator', expectedChangeCount })
    const stale = copy(7)
    gate.resolve()
    await newer
    await stale
    expect(pasteboard.text).toBe('newer')
    expect(await copy(8)).toBe(9)
    expect(pasteboard.text).toBe('simulator')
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
})

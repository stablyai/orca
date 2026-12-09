import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  ipcHandles,
  browserWindows,
  webContentsById,
  trashItem,
  broadcastWhenWslDistroRunning,
  sendToTrustedUIRenderer
} = vi.hoisted(() => {
  const windows: {
    isDestroyed: () => boolean
    webContents: { send: ReturnType<typeof vi.fn> }
  }[] = []
  return {
    ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    browserWindows: windows,
    webContentsById: new Map<
      number,
      { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
    >(),
    trashItem: vi.fn(async (_path: string) => {}),
    broadcastWhenWslDistroRunning: vi.fn(),
    sendToTrustedUIRenderer: vi.fn()
  }
})

vi.mock('../preflight/preflight-wsl-refusal-retry', () => ({
  broadcastWhenWslDistroRunning
}))

vi.mock('../ui', () => ({
  sendToTrustedUIRenderer
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandles.set(channel, listener)
    }),
    on: vi.fn(),
    removeHandler: vi.fn((channel: string) => {
      ipcHandles.delete(channel)
    }),
    removeAllListeners: vi.fn()
  },
  BrowserWindow: {
    getAllWindows: () => browserWindows
  },
  webContents: {
    fromId: (id: number) => webContentsById.get(id) ?? null
  },
  shell: {
    trashItem
  }
}))

import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'

function createFakeSender(id: number, options?: { destroyed?: boolean; mainFrame?: object }) {
  const emitter = new EventEmitter()
  const mainFrame = options?.mainFrame ?? { id: `main-${id}` }
  let destroyed = options?.destroyed ?? false
  return {
    id,
    mainFrame,
    isDestroyed: () => destroyed,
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
    browserWindows.length = 0
    webContentsById.clear()
    trashItem.mockReset()
    trashItem.mockResolvedValue(undefined)
    broadcastWhenWslDistroRunning.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects channels outside the Row 7a allow-list on both schema and backend host', async () => {
    for (const forbidden of [
      'skills:list',
      'plugins:list',
      'sharedBotHosts:list',
      'agentStatus:getSnapshot'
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
    const forwarder = createBackendCoreIpcForwarder({ callRuntimeControl }, { trackSender })
    forwarder.register()

    expect(ipcHandles.size).toBe(BACKEND_CORE_IPC_INVOKE_CHANNELS.length)

    const sender = createFakeSender(7)
    const handler = ipcHandles.get('stats:summary')!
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

  it('forwards allow-listed invokes, handles host send/trash callbacks, and maps backend death to backend_unavailable', async () => {
    const host = createBackendCoreIpcHost()
    host.registrar.handle('stats:summary', () => ({ totalSessions: 42 }))
    host.registrar.handle('aiVault:getScanProgress', (_event, key: string) => ({
      key,
      active: true
    }))

    let backendAlive = true
    const callRuntimeControl = vi.fn(
      async (method: string, params: unknown, signal?: AbortSignal) => {
        if (!backendAlive) {
          throw new Error('Orca disconnected. Try again after it reconnects.')
        }
        expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD)
        const parsed = BackendRuntimeCoreIpcInvokeParamsSchema.parse(params)
        return host.invoke(parsed, signal ?? new AbortController().signal)
      }
    )

    const runtimeForwarder = createBackendRuntimeForwarder({ callRuntimeControl })
    const coreForwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: (s) => runtimeForwarder.trackSender(s) }
    )
    coreForwarder.register()

    const sender = createFakeSender(11)
    const statsHandler = ipcHandles.get('stats:summary')!
    await expect(statsHandler({ sender, senderFrame: sender.mainFrame })).resolves.toEqual({
      totalSessions: 42
    })

    const progressHandler = ipcHandles.get('aiVault:getScanProgress')!
    await expect(
      progressHandler({ sender, senderFrame: sender.mainFrame }, 'local-key')
    ).resolves.toEqual({ key: 'local-key', active: true })

    // Host callbacks: targeted send, broadcast send, and trash.
    const targeted = { isDestroyed: () => false, send: vi.fn() }
    webContentsById.set(11, targeted)
    const winSend = vi.fn()
    browserWindows.push({ isDestroyed: () => false, webContents: { send: winSend } })

    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: 11,
      channel: 'aiVault:scanProgress',
      args: [{ scanKey: 'local-key' }]
    })
    expect(targeted.send).toHaveBeenCalledWith('aiVault:scanProgress', { scanKey: 'local-key' })

    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: null,
      channel: 'aiVault:scanProgress',
      args: [{ scanKey: 'broadcast-key' }]
    })
    expect(winSend).toHaveBeenCalledWith('aiVault:scanProgress', { scanKey: 'broadcast-key' })

    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'trash',
      path: '/tmp/session.jsonl'
    })
    expect(trashItem).toHaveBeenCalledWith('/tmp/session.jsonl')

    // Backend death mid-call fails once with backend_unavailable and next call succeeds after restart.
    backendAlive = false
    const callsBefore = callRuntimeControl.mock.calls.length
    await expect(statsHandler({ sender, senderFrame: sender.mainFrame })).rejects.toMatchObject({
      code: BACKEND_RUNTIME_UNAVAILABLE_CODE,
      message: expect.stringContaining(BACKEND_RUNTIME_UNAVAILABLE_CODE)
    })
    expect(callRuntimeControl.mock.calls.length).toBe(callsBefore + 1)

    backendAlive = true
    await expect(statsHandler({ sender, senderFrame: sender.mainFrame })).resolves.toEqual({
      totalSessions: 42
    })

    coreForwarder.dispose()
    runtimeForwarder.dispose()
    host.dispose()
  })

  it('cancels in-flight aiVault:listSessions on abort and cleans up synthetic senders on destroy', async () => {
    const cancelledTokens: string[] = []
    let releaseList: (() => void) | undefined
    const host = createBackendCoreIpcHost()

    host.registrar.handle(
      'aiVault:listSessions',
      () =>
        new Promise<string>((resolve) => {
          releaseList = () => resolve('done')
        })
    )
    host.registrar.handle(
      'aiVault:cancelListSessions',
      (_event, args: { requestToken?: string }) => {
        if (args?.requestToken) {
          cancelledTokens.push(args.requestToken)
        }
        releaseList?.()
      }
    )

    const controller = new AbortController()
    const inFlight = host.invoke(
      { channel: 'aiVault:listSessions', args: [{ requestToken: 'tok-99' }], senderId: 21 },
      controller.signal
    )
    expect(host.syntheticSenderCount()).toBe(1)

    controller.abort()
    await expect(inFlight).resolves.toBe('done')
    expect(cancelledTokens).toEqual(['tok-99'])

    host.cleanupSender(21)
    expect(host.syntheticSenderCount()).toBe(0)
    host.dispose()
  })

  it('registers WSL issue-command retry in main and clears active AI Vault scan progress on backend disconnect', async () => {
    const callRuntimeControl = vi.fn<() => Promise<unknown>>(async () => ({
      status: 'ok',
      refusedWslDistro: 'Ubuntu'
    }))
    const runtimeForwarder = createBackendRuntimeForwarder({ callRuntimeControl })
    const coreForwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      {
        trackSender: (s) => runtimeForwarder.trackSender(s),
        noteAiVaultScanProgress: (key, active) =>
          runtimeForwarder.noteAiVaultScanProgress(key, active)
      }
    )
    coreForwarder.register()

    const sender = createFakeSender(31)
    const readHandler = ipcHandles.get('hooks:readIssueCommand')!
    await expect(
      readHandler({ sender, senderFrame: sender.mainFrame }, { repoId: 'repo-123' })
    ).resolves.toEqual({ status: 'ok', refusedWslDistro: 'Ubuntu' })
    expect(broadcastWhenWslDistroRunning).toHaveBeenCalledWith('Ubuntu', 'issue-command:repo-123')

    // Query-loaded progress (without a prior push) is also cleared on backend disconnect.
    callRuntimeControl.mockResolvedValueOnce({ phase: 'scanning' })
    const queryProgress = ipcHandles.get('aiVault:getScanProgress')!
    await expect(
      queryProgress({ sender, senderFrame: sender.mainFrame }, 'local-queried')
    ).resolves.toEqual({ phase: 'scanning' })

    const winSend = vi.fn()
    browserWindows.push({ isDestroyed: () => false, webContents: { send: winSend } })
    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: null,
      channel: 'aiVault:scanProgress',
      args: [{ scanKey: 'local-active', progress: { phase: 'scanning' } }]
    })
    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: null,
      channel: 'aiVault:scanProgress',
      args: [{ scanKey: 'local-done', progress: { phase: 'scanning' } }]
    })
    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: null,
      channel: 'aiVault:scanProgress',
      args: [{ scanKey: 'local-done', progress: null }]
    })
    winSend.mockClear()

    runtimeForwarder.clearActiveAiVaultScanProgress()
    expect(winSend).toHaveBeenCalledTimes(2)
    expect(winSend).toHaveBeenCalledWith('aiVault:scanProgress', {
      scanKey: 'local-queried',
      progress: null
    })
    expect(winSend).toHaveBeenCalledWith('aiVault:scanProgress', {
      scanKey: 'local-active',
      progress: null
    })

    // Second clear is a no-op once cleared.
    winSend.mockClear()
    runtimeForwarder.clearActiveAiVaultScanProgress()
    expect(winSend).not.toHaveBeenCalled()

    coreForwarder.dispose()
    runtimeForwarder.dispose()
  })

  it('keeps gh:prRefreshEvent sequences monotonic across backend restarts and preserves in-epoch order', async () => {
    sendToTrustedUIRenderer.mockReset()
    const runtimeForwarder = createBackendRuntimeForwarder({
      callRuntimeControl: vi.fn(async () => null)
    })

    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: null,
      channel: 'gh:prRefreshEvent',
      args: [{ kind: 'result', sequence: 100 }]
    })
    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: null,
      channel: 'gh:prRefreshEvent',
      args: [{ kind: 'result', sequence: 99 }]
    })

    runtimeForwarder.advancePRRefreshSequenceEpoch()

    await runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
      op: 'send',
      senderId: null,
      channel: 'gh:prRefreshEvent',
      args: [{ kind: 'result', sequence: 1 }]
    })

    expect(sendToTrustedUIRenderer.mock.calls).toEqual([
      ['gh:prRefreshEvent', { kind: 'result', sequence: 100 }],
      ['gh:prRefreshEvent', { kind: 'result', sequence: 99 }],
      ['gh:prRefreshEvent', { kind: 'result', sequence: 101 }]
    ])

    runtimeForwarder.dispose()
  })
})

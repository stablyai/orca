import type * as Owner from '../../../shared/backend/desktop-core-owner-switch'
import type * as AppWindowRouting from '../../window/app-window-routing'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  ipcHandles,
  browserWindows,
  webContentsById,
  trashItem,
  broadcastWhenWslDistroRunning,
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
    browserWindows: windows,
    webContentsById: new Map<
      number,
      { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
    >(),
    trashItem: vi.fn(async (_path: string) => {}),
    broadcastWhenWslDistroRunning: vi.fn(),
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

vi.mock('../preflight/preflight-wsl-refusal-retry', () => ({
  broadcastWhenWslDistroRunning
}))

vi.mock('../../window/app-window-routing', async (importOriginal) => ({
  ...(await importOriginal<typeof AppWindowRouting>()),
  sendToAllFullWindows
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
    on: vi.fn(),
    removeHandler: vi.fn((channel: string) => {
      ipcHandles.delete(channel)
    }),
    removeAllListeners: vi.fn()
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
import {
  PR_REFRESH_BACKEND_INCARNATION,
  PR_REFRESH_BACKEND_READY
} from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { ghPullRequestsAndWorkItemsApi } from '../../../preload/api/github/gh-bridge-pull-requests-and-work-items'
import { setPRRefreshRegistrationCheck } from '../../github/pull-requests/refresh/pr-refresh-coordinator'
import { setPRRefreshRendererPort } from '../../github/pull-requests/refresh/pr-refresh-renderer-port'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import type { Store } from '../../persistence/loading-store/store'
import type { StatsCollector } from '../../stats/collector'
import { registerGitHubPRRefreshHandlers } from '../source-control/github-pr-refresh-handlers'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import {
  approveUncHostForSession,
  clearApprovedUncHostsForTest
} from '../filesystem/access/unc-host-approval'
import { registerBackendRepoPickers } from '../repos/repo-folder-picker-handlers'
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
    resetAppWindowRegistryForTests()
    vi.restoreAllMocks()
  })

  it('forwards senderWindow for non-worktree channels from registered full windows', async () => {
    const callRuntimeControl = vi.fn(async () => ({ totalSessions: 1 }))
    const coreForwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    coreForwarder.register()

    const sender = createFakeSender(88)
    registerAppWindow(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry only reads webContents.id and window lifecycle hooks.
      {
        webContents: sender,
        isDestroyed: () => false,
        on: vi.fn(),
        once: vi.fn(),
        off: vi.fn()
      } as unknown as Electron.BrowserWindow,
      { kind: 'workspace', windowKey: 'ws-win-2', restore: 'window-list' }
    )

    try {
      await ipcHandles.get('stats:summary')!({ sender, senderFrame: sender.mainFrame })
      expect(callRuntimeControl).toHaveBeenCalledWith(
        BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
        {
          channel: 'stats:summary',
          args: [],
          senderId: 88,
          senderWindow: { kind: 'workspace', windowKey: 'ws-win-2' }
        },
        expect.any(AbortSignal)
      )
    } finally {
      coreForwarder.dispose()
    }
  })

  it('refreshes full windows on catalog changes while progress stays with its sender', async () => {
    sendToAllFullWindows.mockClear()
    const forwarder = createBackendRuntimeForwarder({ callRuntimeControl: vi.fn() })
    const sender = createFakeSender(71)
    webContentsById.set(sender.id, sender)
    const send = (channel: string, senderId: number | null, ...args: unknown[]) =>
      forwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
        op: 'send',
        senderId,
        channel,
        args
      })
    const connected = forwarder.onCatalogConnectionChanged
    connected(false)
    connected(true)
    expect(sendToAllFullWindows).not.toHaveBeenCalled()
    await send('repos:changed', null)
    await send('sparsePresets:changed', null, { repoId: 'r' })
    await send('repos:clone-progress', 71, { percent: 20 })
    await send('projectGroups:scanNestedProgress', 71, { scanId: 'scan' })
    await send('worktrees:changed', null, { repoId: 'r' })
    connected(false)
    connected(false)
    connected(true)
    connected(true)
    expect(sendToAllFullWindows.mock.calls).toEqual([
      ['repos:changed'],
      ['sparsePresets:changed', { repoId: 'r' }],
      ['worktrees:changed', { repoId: 'r' }],
      ['repos:changed']
    ])
    expect(sender.send.mock.calls).toEqual([
      ['repos:clone-progress', { percent: 20 }],
      ['projectGroups:scanNestedProgress', { scanId: 'scan' }]
    ])
    forwarder.dispose()
  })

  it('looks up the newest local parent anew for each native picker and tolerates backend loss', async () => {
    const { dialog } = await import('electron')
    const sender = createFakeSender(72)
    const callRuntimeControl = vi
      .fn()
      .mockResolvedValueOnce([
        { path: join(tmpdir(), 'first', 'a'), addedAt: 1 },
        { path: join(tmpdir(), 'remote', 'b'), addedAt: 2, connectionId: 'remote' }
      ])
      .mockResolvedValueOnce([{ path: join(tmpdir(), 'second', 'c'), addedAt: 3 }])
      .mockRejectedValueOnce(new Error('offline'))
    const core = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => null }
    )
    registerBackendRepoPickers(() => null, core)
    for (const channel of ['repos:pickFolder', 'repos:pickFolders', 'repos:pickDirectory']) {
      await ipcHandles.get(channel)!({ sender, senderFrame: sender.mainFrame })
    }
    expect(callRuntimeControl.mock.calls.map(([, params]) => params)).toEqual(
      Array.from({ length: 3 }, () => ({ channel: 'repos:list', args: [], senderId: 72 }))
    )
    expect(
      vi.mocked(dialog.showOpenDialog).mock.calls.map(([options]) => options.defaultPath)
    ).toEqual([join(tmpdir(), 'first'), join(tmpdir(), 'second'), undefined])
    core.dispose()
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
      {
        trackSender: (s) => runtimeForwarder.trackSender(s),
        getBackendIncarnation: () => 'runtime'
      }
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
        getBackendIncarnation: () => 'runtime',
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

    await ipcHandles.get('repos:getBaseRefDefault')!(
      { sender, senderFrame: sender.mainFrame },
      { repoId: 'repo-123' }
    )
    expect(broadcastWhenWslDistroRunning).toHaveBeenCalledWith(
      'Ubuntu',
      'base-ref-default:repo-123'
    )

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
    sendToAllFullWindows.mockReset()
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

    expect(sendToAllFullWindows.mock.calls).toEqual([
      ['gh:prRefreshEvent', { kind: 'result', sequence: 100 }],
      ['gh:prRefreshEvent', { kind: 'result', sequence: 99 }],
      ['gh:prRefreshEvent', { kind: 'result', sequence: 101 }]
    ])

    runtimeForwarder.dispose()
  })

  it('re-reports current PR visibility on reconnect and rejects reports from the previous backend', async () => {
    const repoPath = mkdtempSync(join(tmpdir(), 'orca-pr-refresh-reconnect-'))
    const repos = [
      { id: 'repo-1', path: repoPath, displayName: 'Test', badgeColor: '', addedAt: 0 }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This path only reads registered repos and optional runtime settings.
    const store = { getRepos: () => repos } as Store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The visible report handler does not call the stats collector.
    const stats = {} as StatsCollector
    const sendToTrustedUI = vi.fn()
    let host = createBackendCoreIpcHost()
    const register = () =>
      registerGitHubPRRefreshHandlers(
        store,
        stats,
        { notifyPullRequestChangedForRemoteClients: () => {} },
        host.registrar,
        { isRendererOpen: host.hasLiveSender, sendToTrustedUI }
      )
    let incarnation: string | null = 'before'
    const forwarder = createBackendCoreIpcForwarder(
      {
        async callRuntimeControl(_method, params, signal) {
          return host.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal!)
        }
      },
      { trackSender: () => {}, getBackendIncarnation: () => incarnation }
    )
    const sender = createFakeSender(51)
    const invoke = async (channel: string, args: unknown) =>
      ipcHandles.get(channel)!({ sender, senderFrame: sender.mainFrame }, args)
    const backendReady = (next: string) =>
      ipcRendererListeners.get(PR_REFRESH_BACKEND_READY)!(undefined, next)
    let branch: string | null = 'feature/old'
    let generation = 0
    let report: Promise<unknown> | undefined
    const { promise: initialIncarnation, resolve: replyWithInitialIncarnation } =
      Promise.withResolvers<string>()
    ipcRendererInvoke.mockImplementation((channel, args) =>
      channel === PR_REFRESH_BACKEND_INCARNATION ? initialIncarnation : invoke(channel, args)
    )
    const unsubscribe = ghPullRequestsAndWorkItemsApi.onPRRefreshBackendReady(() => {
      report = ghPullRequestsAndWorkItemsApi.reportVisiblePRRefreshCandidates({
        candidates: branch
          ? [{ repoId: 'repo-1', repoPath, repoKind: 'git', branch, cacheKey: branch }]
          : [],
        generation: ++generation
      })
    })

    try {
      execFileSync('git', ['init', '-q', repoPath])
      forwarder.register()
      register()
      replyWithInitialIncarnation('before')
      await initialIncarnation
      await expect(report).resolves.toBe(true)
      const channel = 'gh:reportVisiblePRRefreshCandidates'
      const oldReport = ipcRendererInvoke.mock.lastCall?.[1]

      host.dispose()
      branch = 'feature/visible'
      incarnation = 'after'
      host = createBackendCoreIpcHost()
      register()
      await expect(invoke(channel, oldReport)).resolves.toBe(false)
      expect(host.syntheticSenderCount()).toBe(0)

      backendReady(incarnation)
      await expect(report).resolves.toBe(true)
      await vi.waitFor(() =>
        expect(sendToTrustedUI).toHaveBeenCalledWith(
          'gh:prRefreshEvent',
          expect.objectContaining({
            reason: 'visible',
            aliases: [expect.objectContaining({ branch: 'feature/visible' })],
            outcome: expect.objectContaining({ kind: 'no-pr' })
          })
        )
      )
      const visibleReport = ipcRendererInvoke.mock.lastCall?.[1]

      host.dispose()
      branch = null
      incarnation = 'hidden'
      host = createBackendCoreIpcHost()
      register()
      backendReady(incarnation)
      await expect(report).resolves.toBe(true)
      expect(ipcRendererInvoke).toHaveBeenLastCalledWith(channel, {
        candidates: [],
        generation: 3,
        backendIncarnation: 'hidden'
      })
      await expect(invoke(channel, visibleReport)).resolves.toBe(false)
    } finally {
      unsubscribe()
      ipcRendererInvoke.mockReset()
      host.dispose()
      forwarder.dispose()
      setPRRefreshRendererPort(null)
      setPRRefreshRegistrationCheck(null)
      rmSync(repoPath, { recursive: true, force: true })
    }
  })

  it('strips untrusted sessionApprovedUncHosts from renderer fs:watchWorktree args and forwards main session approvals', async () => {
    clearApprovedUncHostsForTest()
    const callRuntimeControl = vi.fn(async () => 'watching')
    const coreForwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'runtime' }
    )
    coreForwarder.register()
    const sender = createFakeSender(91)
    const event = { sender, senderFrame: sender.mainFrame }
    const handler = ipcHandles.get('fs:watchWorktree')!

    try {
      await handler(event, {
        worktreePath: '\\\\spoofed.corp\\team',
        sessionApprovedUncHosts: ['spoofed.corp']
      })
      expect(callRuntimeControl).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({
          channel: 'fs:watchWorktree',
          args: [{ worktreePath: '\\\\spoofed.corp\\team' }]
        }),
        expect.any(AbortSignal)
      )

      approveUncHostForSession('APPROVED.CORP')
      await handler(event, { worktreePath: '\\\\approved.corp\\team' })
      expect(callRuntimeControl).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({
          channel: 'fs:watchWorktree',
          args: [
            {
              worktreePath: '\\\\approved.corp\\team',
              sessionApprovedUncHosts: ['approved.corp']
            }
          ]
        }),
        expect.any(AbortSignal)
      )
    } finally {
      clearApprovedUncHostsForTest()
      coreForwarder.dispose()
    }
  })
})

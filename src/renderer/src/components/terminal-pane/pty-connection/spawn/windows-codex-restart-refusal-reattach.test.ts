import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type TabEntry = { id: string; generation?: number; ptyId?: string | null }
const { storeState, toastError, requestTerminalPaneRecovery } = vi.hoisted(() => {
  const state: {
    repos: unknown[]
    worktreesByRepo: Record<string, unknown[]>
    detectedWorktreesByRepo: Record<string, unknown[]>
    folderWorkspaces: unknown[]
    projectGroups: unknown[]
    runtimeEnvironments: unknown[]
    terminalPaneResumeOutcomesByPaneKey: Record<string, unknown>
    deleteStateByWorktreeId: Record<string, unknown>
    tabsByWorktree: Record<string, TabEntry[]>
    terminalLayoutsByTabId: Record<
      string,
      {
        root?: { type: 'leaf'; leafId: string }
        ptyIdsByLeafId?: Record<string, string>
      }
    >
    codexRestartNoticeByPtyId: Record<
      string,
      {
        restartRequested?: true
        dismissed?: true
        previousAccountLabel?: string
        nextAccountLabel?: string
        previousAccountId?: string | null
        nextAccountId?: string | null
      }
    >
    settings?: { codexShareHistoryAcrossAccounts?: boolean }
    markCodexRestartNotices: ReturnType<typeof vi.fn>
    reopenCodexRestartPrompt: ReturnType<typeof vi.fn>
    dismissCodexRestartNotices: ReturnType<typeof vi.fn>
    replaceTerminalLayoutPanePtyId: ReturnType<typeof vi.fn>
  } = {
    repos: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    runtimeEnvironments: [],
    terminalPaneResumeOutcomesByPaneKey: {},
    deleteStateByWorktreeId: {},
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    codexRestartNoticeByPtyId: {},
    settings: { codexShareHistoryAcrossAccounts: true },
    markCodexRestartNotices: vi.fn(
      (
        notices: {
          ptyId: string
          previousAccountLabel: string
          nextAccountLabel: string
          previousAccountId?: string | null
          nextAccountId?: string | null
        }[]
      ) => {
        for (const notice of notices) {
          state.codexRestartNoticeByPtyId[notice.ptyId] = {
            previousAccountLabel: notice.previousAccountLabel,
            nextAccountLabel: notice.nextAccountLabel,
            previousAccountId: notice.previousAccountId,
            nextAccountId: notice.nextAccountId
          }
        }
        return notices.map((n) => n.ptyId)
      }
    ),
    reopenCodexRestartPrompt: vi.fn((ptyId: string) => {
      const notice = state.codexRestartNoticeByPtyId[ptyId]
      if (notice?.restartRequested) {
        const { restartRequested: _restartRequested, ...kept } = notice
        state.codexRestartNoticeByPtyId[ptyId] = kept
      }
    }),
    dismissCodexRestartNotices: vi.fn((ptyIds: string[]) => {
      for (const id of ptyIds) {
        if (state.codexRestartNoticeByPtyId[id]) {
          state.codexRestartNoticeByPtyId[id] = { dismissed: true }
        }
      }
    }),
    replaceTerminalLayoutPanePtyId: vi.fn((tabId: string, leafId: string, ptyId: string) => {
      const layout = state.terminalLayoutsByTabId[tabId]
      if (layout) {
        layout.ptyIdsByLeafId = { ...layout.ptyIdsByLeafId, [leafId]: ptyId }
      }
    })
  }
  return { storeState: state, toastError: vi.fn(), requestTerminalPaneRecovery: vi.fn() }
})

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/hooks/ipc-events/agent-status/agent-status-startup-snapshot', () => ({
  isAgentStatusStartupSnapshotReady: () => true,
  awaitAgentStatusStartupSnapshot: async () => {}
}))
vi.mock('../../render-health/recovery/terminal-pane-recovery', () => ({
  requestTerminalPaneRecovery
}))
vi.mock('@/app-shell/platform/renderer-app-platform', () => ({
  getRendererAppPlatform: () => 'win32'
}))

import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  windowsCodexRestartRefusalText
} from '@/lib/agent-session/accounts/agent-account-restart-startup'
import { bindStartFreshSpawn } from './fresh-spawn-start'
import { connectIpcPty } from '../../pty-transport/ipc/ipc-pty-connect'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'

const WORKTREE_ID = 'repo::/wt'
const TAB_ID = 'tab-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const OLD_PTY_ID = 'repo::/wt@@old-codex'

function makeSession() {
  let callbacks: Parameters<PtyTransport['connect']>[0]['callbacks'] = {}
  let boundPtyId: string | null = null
  let replacedPtyId: string | null = OLD_PTY_ID
  const waitTeardowns: (() => void)[] = []
  const noop = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests refusal recovery transitions on the session bag.
  const session = {
    pane: { id: 1, leafId: LEAF_ID, terminal: {} },
    cacheKey: `${TAB_ID}:${LEAF_ID}`,
    pendingSpawnKey: `${TAB_ID}:${LEAF_ID}`,
    runtimeEnvironmentId: null,
    tabGeneration: 1,
    terminalRecoveryGeneration: 1,
    terminalRecoveryInstance: { id: 'rec-1' },
    transportStreamGeneration: 1,
    authoritativeReattachGeneration: 0,
    remotePtyIncarnationId: null,
    cols: 80,
    rows: 24,
    disposed: false,
    userRestart: true,
    pendingReplacedPtyId: replacedPtyId,
    claimPendingReplacedPtyId: () => {
      const id = replacedPtyId
      replacedPtyId = session.pendingReplacedPtyId = null
      return id
    },
    paneStartup: { command: 'codex', launchAgent: 'codex' },
    pendingStartupCommand: { command: 'codex' },
    transportOptions: {
      worktreeId: WORKTREE_ID,
      tabId: TAB_ID,
      leafId: LEAF_ID,
      command: 'codex',
      launchAgent: 'codex' as const,
      startupCommandDelivery: 'shell-ready' as const
    },
    waitTeardowns,
    deps: {
      worktreeId: WORKTREE_ID,
      tabId: TAB_ID,
      isVisibleRef: { current: true },
      paneTransportsRef: { current: new Map() },
      consumeSuppressedPtyExit: vi.fn(() => true),
      updateTabPtyId: vi.fn(),
      clearTabPtyId: vi.fn(),
      releaseResumeInPlace: vi.fn()
    },
    clearPaneMode2031State: noop,
    clearHiddenOutputRestoreState: noop,
    resetFreshSpawnFollowOutput: noop,
    groundInputModesForNewProcess: noop,
    prepareFreshShellViewportForSpawn: noop,
    shouldDeclareHiddenAtSpawn: () => false,
    mergeStartupEnvWithPaneIdentity: (env: Record<string, string>) => env,
    buildColdRestoreAgentResumeStartup: () => null,
    beginReattachLiveDataDeferral: noop,
    finishReattachLiveDataDeferral: noop,
    clearRegisteredStartupLaunchConfig: noop,
    keepResumeRecordAfterColdRestoreSpawn: noop,
    bindActivePanePty: (ptyId: string) => {
      const tab = storeState.tabsByWorktree[WORKTREE_ID]?.find((t) => t.id === TAB_ID)
      if (tab) {
        tab.ptyId = ptyId
      }
    },
    reconcilePtySizeAfterSpawn: noop,
    registerPaneSerializerFor: noop,
    noteBoundProcessIncarnation: noop,
    settlePaneAttachAttempt: vi.fn(),
    reportError: vi.fn(),
    handleReattachResult: vi.fn(async () => true),
    captureTransportOutputCallbacks: (onError: (msg: string) => void) => ({
      generation: (session.transportStreamGeneration += 1),
      launchContext: {},
      callbacks: { onData: noop, onExit: noop, onError }
    })
  } as unknown as ConnectPanePtySession
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drives real connectIpcPty through a minimal transport wrapper.
  const transport = {
    connect: (options: Parameters<PtyTransport['connect']>[0]) =>
      connectIpcPty(options, {
        transportOptions: session.transportOptions,
        handlers: {
          registerData: noop,
          registerExit: () => true,
          unregisterData: noop,
          unregisterAll: noop,
          clearAccumulatedState: noop
        },
        isDestroyed: () => session.disposed,
        isExpectedExitCurrent: () => false,
        ownsPtyId: (id) => boundPtyId === id,
        bind: (id) => {
          boundPtyId = id
          const tab = storeState.tabsByWorktree[WORKTREE_ID]?.find((t) => t.id === TAB_ID)
          if (tab) {
            tab.ptyId = id
          }
        },
        isCurrent: (id) => !session.disposed && boundPtyId === id,
        setCallbacks: (next) => (callbacks = next),
        getCallbacks: () => callbacks
      }),
    getPtyId: () => boundPtyId,
    isConnected: () => boundPtyId !== null
  } as unknown as PtyTransport
  session.transport = transport
  session.deps.paneTransportsRef.current.set(1, transport)
  bindStartFreshSpawn(session)
  return session
}

describe('Windows Codex restart refusal recovery', () => {
  const spawnMock = vi.fn()
  const killMock = vi.fn(async () => undefined)
  const forgetStalePanesMock = vi.fn(async () => undefined)
  const listStalePanesMock = vi.fn<
    () => Promise<
      { ptyId: string; launchAccountId: string | null; activeAccountId: string | null }[]
    >
  >(async () => [])
  const listAccountsMock = vi.fn<() => Promise<{ accounts: { id: string; email: string }[] }>>(
    async () => ({ accounts: [] })
  )

  beforeEach(() => {
    spawnMock.mockReset()
    killMock.mockClear()
    forgetStalePanesMock.mockClear()
    listStalePanesMock.mockReset().mockResolvedValue([])
    listAccountsMock.mockReset().mockResolvedValue({ accounts: [] })
    toastError.mockClear()
    requestTerminalPaneRecovery.mockClear()
    storeState.markCodexRestartNotices.mockClear()
    storeState.reopenCodexRestartPrompt.mockClear()
    storeState.dismissCodexRestartNotices.mockClear()
    storeState.tabsByWorktree = { [WORKTREE_ID]: [{ id: TAB_ID, generation: 1, ptyId: null }] }
    storeState.terminalLayoutsByTabId = { [TAB_ID]: { ptyIdsByLeafId: {} } }
    storeState.codexRestartNoticeByPtyId = { [OLD_PTY_ID]: { restartRequested: true } }
    vi.stubGlobal('window', {
      api: {
        codexAccounts: {
          forgetStalePanes: forgetStalePanesMock,
          listStalePanes: listStalePanesMock,
          list: listAccountsMock
        },
        pty: {
          spawn: spawnMock,
          kill: killMock,
          onData: () => () => {},
          onReplay: () => () => {},
          onExit: () => () => {},
          declarePendingPaneSerializer: async () => 1,
          clearPendingPaneSerializer: async () => undefined,
          settlePaneSerializer: async () => undefined
        }
      }
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reattaches the kept PTY on a pre-stop refusal without showing Terminal error', async () => {
    spawnMock
      .mockRejectedValueOnce(new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING))
      .mockResolvedValueOnce({ id: OLD_PTY_ID, isReattach: true })
    const session = makeSession()
    await session.startFreshSpawn()
    await vi.waitFor(() => expect(session.handleReattachResult).toHaveBeenCalledTimes(1))
    expect(spawnMock.mock.calls[0]?.[0]).toMatchObject({ replacesPtyId: OLD_PTY_ID })
    expect(spawnMock.mock.calls[1]?.[0]).toMatchObject({
      sessionId: OLD_PTY_ID,
      command: undefined
    })
    expect(spawnMock.mock.calls[1]?.[0]?.launchAgent).toBeUndefined()
    expect(spawnMock.mock.calls[1]?.[0]?.replacesPtyId).toBeUndefined()
    expect(session.reportError).not.toHaveBeenCalled()
    expect(session.deps.consumeSuppressedPtyExit).toHaveBeenCalledWith(OLD_PTY_ID)
    expect(storeState.reopenCodexRestartPrompt).toHaveBeenCalledWith(OLD_PTY_ID)
    expect(storeState.dismissCodexRestartNotices).not.toHaveBeenCalled()
    expect(storeState.codexRestartNoticeByPtyId[OLD_PTY_ID]).toEqual({})
    expect(forgetStalePanesMock).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith(windowsCodexRestartRefusalText(), {
      id: 'codex-restart-shared-windows-history'
    })
    expect(killMock).not.toHaveBeenCalled()
    expect(requestTerminalPaneRecovery).not.toHaveBeenCalled()
  })

  it('rebinds a parked tab or kills a closed tab PTY if unmounted mid-refusal', async () => {
    let rejectSpawn!: (error: Error) => void
    spawnMock.mockImplementationOnce(() => new Promise((_, reject) => (rejectSpawn = reject)))
    const parked = makeSession()
    const parkedAttempt = parked.startFreshSpawn()
    parked.disposed = true
    rejectSpawn(new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING))
    await expect(parkedAttempt).resolves.toBe(OLD_PTY_ID)
    expect(parked.deps.updateTabPtyId).toHaveBeenCalledWith(TAB_ID, OLD_PTY_ID)
    expect(storeState.terminalLayoutsByTabId[TAB_ID]?.ptyIdsByLeafId?.[LEAF_ID]).toBe(OLD_PTY_ID)
    expect(killMock).not.toHaveBeenCalled()

    storeState.terminalLayoutsByTabId = { [TAB_ID]: { ptyIdsByLeafId: {} } }
    spawnMock.mockImplementationOnce(() => new Promise((_, reject) => (rejectSpawn = reject)))
    const closed = makeSession()
    const closedAttempt = closed.startFreshSpawn()
    storeState.tabsByWorktree[WORKTREE_ID] = []
    closed.disposed = true
    rejectSpawn(new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING))
    await expect(closedAttempt).resolves.toBeNull()
    await vi.waitFor(() => expect(killMock).toHaveBeenCalledWith(OLD_PTY_ID, { replaced: true }))

    killMock.mockClear()
    storeState.tabsByWorktree[WORKTREE_ID] = [{ id: TAB_ID, generation: 1, ptyId: 'pty-sibling' }]
    storeState.terminalLayoutsByTabId = {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: '22222222-2222-4222-8222-222222222222' },
        ptyIdsByLeafId: {}
      }
    }
    spawnMock.mockImplementationOnce(() => new Promise((_, reject) => (rejectSpawn = reject)))
    const closedLeaf = makeSession()
    const closedLeafAttempt = closedLeaf.startFreshSpawn()
    closedLeaf.disposed = true
    rejectSpawn(new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING))
    await expect(closedLeafAttempt).resolves.toBeNull()
    await vi.waitFor(() => expect(killMock).toHaveBeenCalledWith(OLD_PTY_ID, { replaced: true }))
    expect(closedLeaf.deps.updateTabPtyId).not.toHaveBeenCalled()
  })

  it('keeps post-stop refusals on the pane error path without reattaching', async () => {
    spawnMock.mockRejectedValueOnce(new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE))
    const session = makeSession()
    await expect(session.startFreshSpawn()).resolves.toBeNull()
    await Promise.resolve()
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(session.reportError).toHaveBeenCalledWith(windowsCodexRestartRefusalText())
    expect(session.settlePaneAttachAttempt).toHaveBeenCalledWith('failed')
    expect(session.handleReattachResult).not.toHaveBeenCalled()
    expect(requestTerminalPaneRecovery).not.toHaveBeenCalled()
  })

  it('restores the restart prompt and shows the refusal toast when a Windows replacement stays on the old account', async () => {
    const replacementPtyId = 'repo::/wt@@replacement-old-account'
    spawnMock.mockResolvedValueOnce({ id: replacementPtyId })
    listStalePanesMock.mockResolvedValueOnce([
      { ptyId: replacementPtyId, launchAccountId: 'acc-old', activeAccountId: 'acc-new' }
    ])
    listAccountsMock.mockResolvedValueOnce({
      accounts: [
        { id: 'acc-old', email: 'old@example.test' },
        { id: 'acc-new', email: 'new@example.test' }
      ]
    })
    storeState.codexRestartNoticeByPtyId = {}
    const session = makeSession()
    await expect(session.startFreshSpawn()).resolves.toBe(replacementPtyId)
    await vi.waitFor(() =>
      expect(storeState.codexRestartNoticeByPtyId[replacementPtyId]).toEqual({
        previousAccountLabel: 'old@example.test',
        nextAccountLabel: 'new@example.test',
        previousAccountId: 'acc-old',
        nextAccountId: 'acc-new'
      })
    )
    expect(listStalePanesMock).toHaveBeenCalledWith({ ptyIds: [replacementPtyId] })
    expect(toastError).toHaveBeenCalledWith(windowsCodexRestartRefusalText(), {
      id: 'codex-restart-shared-windows-history'
    })
  })

  it('skips restoring the restart prompt and toast if the tab closes while listing accounts', async () => {
    const replacementPtyId = 'repo::/wt@@replacement-closed-mid-list'
    let resolveList!: (value: { accounts: { id: string; email: string }[] }) => void
    spawnMock.mockResolvedValueOnce({ id: replacementPtyId })
    listStalePanesMock.mockResolvedValueOnce([
      { ptyId: replacementPtyId, launchAccountId: 'acc-old', activeAccountId: 'acc-new' }
    ])
    listAccountsMock.mockImplementationOnce(() => new Promise((resolve) => (resolveList = resolve)))
    storeState.codexRestartNoticeByPtyId = {}
    const session = makeSession()
    await expect(session.startFreshSpawn()).resolves.toBe(replacementPtyId)
    await vi.waitFor(() => expect(listAccountsMock).toHaveBeenCalledTimes(1))
    // Simulate closeTab while api.list() is pending.
    storeState.tabsByWorktree[WORKTREE_ID] = []
    storeState.terminalLayoutsByTabId = {}
    resolveList({
      accounts: [
        { id: 'acc-old', email: 'old@example.test' },
        { id: 'acc-new', email: 'new@example.test' }
      ]
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(storeState.codexRestartNoticeByPtyId[replacementPtyId]).toBeUndefined()
    expect(storeState.markCodexRestartNotices).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })
})

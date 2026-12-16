import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const mocks = vi.hoisted(() => {
  const layoutApplyCalls: { worktreeId: string; command: unknown }[] = []
  const reportedErrors: { paneId: number; message: string }[] = []
  const storeState = {
    activeWorktreeId: '',
    folderWorkspaces: [],
    pendingInitialCwdByTabId: {},
    pendingStartupByTabId: {},
    ptyIdsByTabId: {},
    repos: [],
    sleepingAgentSessionsByPaneKey: {},
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    terminalPaneStartsByPaneKey: {},
    worktreesByRepo: {},
    consumeSuppressedPtyExit: () => false,
    isPtyShutdownPending: () => false
  }
  return { layoutApplyCalls, reportedErrors, storeState }
})

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => mocks.storeState }
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => mocks.storeState }
}))
vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => null
}))
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    worktreeId: string,
    command: unknown,
    handlers: { apply?: () => void }
  ) => {
    mocks.layoutApplyCalls.push({ worktreeId, command })
    handlers.apply?.()
    return true
  }
}))
vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', () => ({
  scheduleRuntimeGraphSync: vi.fn()
}))
vi.mock('@/hooks/ipc-events/agent-status/agent-status-startup-snapshot', () => ({
  isAgentStatusStartupSnapshotReady: () => true,
  awaitAgentStatusStartupSnapshot: () => Promise.resolve()
}))

import { resetPaneStartOwnersForTests } from '@/store/terminals/tabs/creation/pane-start-owner'
import { runDeferredSessionAttach } from '../deferred-session-attach'

const WORKTREE_ID = 'wt-1'
const TAB_ID = 'tab-restored-1'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const DEAD_PTY_ID = 'pty-dead'

function makeRestoredSession(
  connect: ConnectPanePtySession['transport']['connect']
): ConnectPanePtySession {
  const transport = {
    connect,
    attach: vi.fn(() => Promise.resolve(null)),
    getPtyId: () => null
  }
  const pane = { id: 1, leafId: LEAF_ID }
  const deps = {
    tabId: TAB_ID,
    worktreeId: WORKTREE_ID,
    restoredLeafId: LEAF_ID,
    restoredPtyIdByLeafId: { [LEAF_ID]: DEAD_PTY_ID },
    isVisibleRef: { current: true },
    paneTransportsRef: { current: new Map([[1, transport]]) },
    onPtyErrorRef: {
      current: (paneId: number, message: string) => {
        mocks.reportedErrors.push({ paneId, message })
      }
    },
    onPaneProcessDied: vi.fn(),
    clearTabPtyId: vi.fn(),
    isPtyShutdownPending: () => false,
    consumeSuppressedPtyExit: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attach path reads only this session surface.
  return {
    pane,
    deps,
    cacheKey: PANE_KEY,
    disposed: false,
    runtimeEnvironmentId: null,
    unservedSshTargetId: null,
    legacyRelayBridgePtyId: null,
    transport,
    transportStreamGeneration: 1,
    waitTeardowns: [],
    pendingReplacedPtyId: null,
    claimPendingReplacedPtyId: () => null,
    getSleepingRecordForPane: () => null,
    buildColdRestoreAgentResumeStartup: () => null,
    captureTransportOutputCallbacks: () => ({
      generation: 1,
      launchContext: null,
      callbacks: {}
    }),
    beginReattachLiveDataDeferral: () => {},
    finishReattachLiveDataDeferral: () => {},
    shouldDeclareHiddenAtSpawn: () => false,
    resetFreshSpawnFollowOutput: () => {},
    showSessionRestoredBanner: () => {},
    settlePaneAttachAttempt: () => {},
    handleReattachResult: vi.fn(() => Promise.resolve(true)),
    applyInitialAgentStatus: vi.fn(),
    settlePaneSerializerAfterReplay: vi.fn(() => Promise.resolve()),
    enterSpawnDeferredSleep: vi.fn(),
    reportError: (message: string) => {
      mocks.reportedErrors.push({ paneId: 1, message })
    },
    startFreshSpawn: vi.fn(() => Promise.resolve(null)),
    startFreshColdRestoreAgentResume: vi.fn(() => Promise.resolve(null))
  } as unknown as ConnectPanePtySession
}

describe('a restored main-owned local pane with a retained dead binding', () => {
  beforeEach(() => {
    resetPaneStartOwnersForTests()
    mocks.layoutApplyCalls.length = 0
    mocks.reportedErrors.length = 0
    mocks.storeState.activeWorktreeId = WORKTREE_ID
    mocks.storeState.tabsByWorktree = {
      [WORKTREE_ID]: [{ id: TAB_ID, ptyId: DEAD_PTY_ID, generation: 0 }]
    }
    mocks.storeState.terminalLayoutsByTabId = {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        ptyIdsByLeafId: { [LEAF_ID]: DEAD_PTY_ID }
      }
    }
    vi.stubGlobal('window', {
      api: {
        pty: {
          declarePendingPaneSerializer: async () => 1,
          clearPendingPaneSerializer: async () => {},
          settlePaneSerializer: async () => {}
        }
      }
    })
  })

  it('attaches through main and shows the process-exit card instead of retrying pty:spawn', async () => {
    const replies: unknown[] = []
    const connect = vi.fn(
      (options: Parameters<ConnectPanePtySession['transport']['connect']>[0]) => {
        if (options.attachPane) {
          const reply = { state: 'exited', exitCode: 1 } as const
          replies.push(reply)
          options.attachPane.onReply(reply)
          return Promise.resolve(undefined)
        }
        options.callbacks.onError?.(
          "Error invoking remote method 'pty:spawn': Error: terminal_pane_not_live"
        )
        return Promise.resolve(undefined)
      }
    )
    const session = makeRestoredSession(connect)

    runDeferredSessionAttach(session)

    await vi.waitFor(() =>
      expect(session.deps.onPaneProcessDied).toHaveBeenCalledWith({
        paneId: 1,
        exitCode: 1,
        startup: null,
        reason: 'process-failed'
      })
    )
    expect(session.transport.connect).toHaveBeenCalledTimes(1)
    expect(session.transport.connect).toHaveBeenCalledWith(
      expect.objectContaining({ attachPane: expect.any(Object) })
    )
    expect(session.transport.connect).not.toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: DEAD_PTY_ID, attachOnlyView: true })
    )
    expect(replies).toEqual([{ state: 'exited', exitCode: 1 }])
    expect(mocks.layoutApplyCalls).toEqual([])
    expect(mocks.reportedErrors).toEqual([])
  })
})

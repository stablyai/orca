import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type GroupWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  cancelPendingSimulatorPaneShutdown,
  scheduleSimulatorPaneManagedShutdown,
  shutdownManagedSimulatorIfNoPane
} from './simulator-pane-shutdown-scheduler'

const WORKTREE_ID = 'repo-a::/work/wt-1'
const WS_IDENTITY = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKTREE_ID)

describe('simulator-pane-shutdown-scheduler multi-window ownership', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  const originalWindow = globalThis.window

  function installFakeWindow(
    windowKey: string,
    windowKind: 'main' | 'tab',
    listOtherWindowTabs?: () => Promise<unknown[]>
  ) {
    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          ownership: {
            windowKey,
            windowKind,
            ...(listOtherWindowTabs ? { listOtherWindowTabs } : {})
          }
        }
      },
      configurable: true,
      writable: true
    })
  }

  afterEach(() => {
    cancelPendingSimulatorPaneShutdown(WORKTREE_ID)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
    vi.useRealTimers()
  })

  it('does not schedule or run managed shutdown when the workspace moved to another window', async () => {
    const shutdownManagedSimulator = vi.fn()
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-popout',
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WORKTREE_ID }
          ]
        }
      ],
      ownerByWorkspace: { [WS_IDENTITY]: 'win-popout' }
    })

    const scheduled = scheduleSimulatorPaneManagedShutdown(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [],
      shutdownManagedSimulator
    })
    expect(scheduled).toBe(false)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(shutdownManagedSimulator).not.toHaveBeenCalled()

    const immediate = await shutdownManagedSimulatorIfNoPane(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [],
      shutdownManagedSimulator
    })
    expect(immediate).toBe(false)
    expect(shutdownManagedSimulator).not.toHaveBeenCalled()
  })

  it('aborts an already-scheduled grace timer if the workspace moves before 1.5 s elapses', async () => {
    const shutdownManagedSimulator = vi.fn()

    const scheduled = scheduleSimulatorPaneManagedShutdown(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [],
      shutdownManagedSimulator
    })
    expect(scheduled).toBe(true)

    // Ownership transfers to the pop-out window before the 1.5 s grace timer fires.
    await vi.advanceTimersByTimeAsync(500)
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-popout',
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WORKTREE_ID }
          ]
        }
      ],
      ownerByWorkspace: { [WS_IDENTITY]: 'win-popout' }
    })

    await vi.advanceTimersByTimeAsync(2_000)
    expect(shutdownManagedSimulator).not.toHaveBeenCalled()
  })

  it('still shuts down after the grace window when the owning window closes its last simulator tab', async () => {
    const shutdownManagedSimulator = vi.fn()
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY }
    })

    const scheduled = scheduleSimulatorPaneManagedShutdown(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [],
      shutdownManagedSimulator
    })
    expect(scheduled).toBe(true)

    await vi.advanceTimersByTimeAsync(1_500)
    expect(shutdownManagedSimulator).toHaveBeenCalledTimes(1)
    expect(shutdownManagedSimulator).toHaveBeenCalledWith(WORKTREE_ID)
  })

  it('does not shut down main simulator when a tab window moves its simulator tab to main and stays open (REVIEW-57572 #1)', async () => {
    installFakeWindow('tab-win-1', 'tab')
    const shutdownManagedSimulator = vi.fn()
    const tabWindowClaim: GroupWindowClaim = {
      kind: 'group',
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: WORKTREE_ID,
      groupId: 'grp-pop',
      returnTo: { groupId: 'grp-main', beforeTabId: null }
    }

    // 1. After move commits: tab-win-1 stays open with tab-term-2, while tab-sim-1 moved back to main.
    setWindowOwnershipSnapshot({
      claims: [{ windowKey: 'tab-win-1', claims: [tabWindowClaim] }],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY },
      splitByWorkspace: {
        [WS_IDENTITY]: [{ windowKey: 'tab-win-1', tabIds: ['tab-term-2'] }]
      }
    })
    const scheduledAfterMove = scheduleSimulatorPaneManagedShutdown(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [{ id: 'tab-term-2', contentType: 'terminal' }],
      shutdownManagedSimulator
    })
    expect(scheduledAfterMove).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(shutdownManagedSimulator).not.toHaveBeenCalled()

    // 2. Even if unmount ran before the snapshot push arrived, the 1.5 s timer aborts once ownerOfTab flips to main.
    setWindowOwnershipSnapshot({
      claims: [{ windowKey: 'tab-win-1', claims: [tabWindowClaim] }],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY },
      splitByWorkspace: {
        [WS_IDENTITY]: [{ windowKey: 'tab-win-1', tabIds: ['tab-sim-1', 'tab-term-2'] }]
      }
    })
    const scheduledBeforePush = scheduleSimulatorPaneManagedShutdown(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [{ id: 'tab-term-2', contentType: 'terminal' }],
      shutdownManagedSimulator
    })
    expect(scheduledBeforePush).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    setWindowOwnershipSnapshot({
      claims: [{ windowKey: 'tab-win-1', claims: [tabWindowClaim] }],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY },
      splitByWorkspace: {
        [WS_IDENTITY]: [{ windowKey: 'tab-win-1', tabIds: ['tab-term-2'] }]
      }
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(shutdownManagedSimulator).not.toHaveBeenCalled()
  })

  it('does not shut down tab window simulator when main pops its simulator tab out (REVIEW-57572 #7)', async () => {
    installFakeWindow(MAIN_WINDOW_KEY, 'main')
    const shutdownManagedSimulator = vi.fn()
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY }
    })

    // Unmount fires in main while pop-out is in flight; snapshot then assigns tab-sim-1 to tab-win-1.
    const scheduled = scheduleSimulatorPaneManagedShutdown(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [],
      shutdownManagedSimulator
    })
    expect(scheduled).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'tab-win-1',
          claims: [
            {
              kind: 'group',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: WORKTREE_ID,
              groupId: 'grp-pop',
              returnTo: { groupId: 'grp-main', beforeTabId: null }
            }
          ]
        }
      ],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY },
      splitByWorkspace: {
        [WS_IDENTITY]: [{ windowKey: 'tab-win-1', tabIds: ['tab-sim-1'] }]
      }
    })

    await vi.advanceTimersByTimeAsync(2_000)
    expect(shutdownManagedSimulator).not.toHaveBeenCalled()
  })

  it('does not shut down simulator when closing main tab while another simulator tab remains in a tab window', async () => {
    const listOtherWindowTabs = vi.fn(async () => [
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WORKTREE_ID,
        tabId: 'tab-sim-2',
        entityId: 'tab-sim-2',
        groupId: 'grp-pop',
        contentType: 'simulator',
        title: 'Simulator',
        createdAt: 1,
        windowKey: 'tab-win-1'
      }
    ])
    installFakeWindow(MAIN_WINDOW_KEY, 'main', listOtherWindowTabs)
    const shutdownManagedSimulator = vi.fn()
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY },
      splitByWorkspace: {
        [WS_IDENTITY]: [{ windowKey: 'tab-win-1', tabIds: ['tab-sim-2'] }]
      }
    })

    const scheduled = scheduleSimulatorPaneManagedShutdown(WORKTREE_ID, 'tab-sim-1', {
      getTabsForWorktree: () => [],
      shutdownManagedSimulator
    })
    expect(scheduled).toBe(true)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(listOtherWindowTabs).toHaveBeenCalledTimes(1)
    expect(shutdownManagedSimulator).not.toHaveBeenCalled()
  })
})

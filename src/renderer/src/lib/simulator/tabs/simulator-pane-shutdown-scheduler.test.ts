import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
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

  afterEach(() => {
    cancelPendingSimulatorPaneShutdown(WORKTREE_ID)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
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
})

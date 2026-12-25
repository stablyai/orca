import { useAppStore } from '@/store/index'
import {
  captureWorkspaceSelection,
  restoreWorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'
import type { WorkspaceSelection } from '@/lib/workspace/ownership/active-workspace-host'
import { isTabWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  clearWorktreeSleepIntent,
  markWorktreeSleepIntent,
  withWorktreeSleepTeardown
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { noteWorkspaceSleepStarted } from '@/lib/workspace/sleep/workspace-sleep-cause'
import { preserveSidebarWorktreePosition } from './sleep-worktree-sidebar-position'
import { markWorktreeTabsForActivationSpawn } from '@/store/slices/tabs/worktree-terminal-tab-respawn'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { toastWorkspaceSleepOutcome } from './sleep-worktree-flow'
import type { HostTerminalStop } from '@/store/terminals/terminal-actions'
import type { WorkspaceSleepNotice } from '../../../../../../shared/workspace/lifecycle/workspace-sleep'

type FollowedSleep = {
  settle: (stop: HostTerminalStop) => void
  stopWatchingReopen: () => void
  teardown: Promise<Error | null>
  /** The selection to put back if the sleep fails and the user picked nothing meanwhile. */
  selectionBeforeSleep: WorkspaceSelection | null
}

const followed = new Map<string, FollowedSleep>()

/** Tells main once if the user opens the workspace before its sleep ends: its VM then keeps running. */
function watchReopenDuringSleep(worktreeId: string): () => void {
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.activeWorktreeId === worktreeId) {
      unsubscribe()
      // Best effort: a missed note only suspends a VM the user can resume.
      void Promise.resolve()
        .then(() => window.api.worktrees.sleepReopened(worktreeId))
        .catch(() => {})
    }
  })
  return unsubscribe
}

/** On main’s started notice, guard panes before exits; on ended, commit teardown or restore failed sleeps. */
export function followWorkspaceSleep(
  notice: WorkspaceSleepNotice,
  options: { keepBrowserTabs?: boolean; reportTeardownFailure?: boolean } = {}
): Promise<void> | void {
  const { worktreeId } = notice
  // A tab window cannot leave its workspace: its panes sleep in view until the user resumes one.
  const staysShown = isTabWindow()
  if (notice.phase === 'failed') {
    toastWorkspaceSleepOutcome(notice.outcome)
    return
  }
  if (notice.phase === 'started') {
    noteWorkspaceSleepStarted(worktreeId, notice.projectMovePauseId !== undefined)
    const previous = followed.get(worktreeId)
    previous?.stopWatchingReopen()
    previous?.settle({ failed: true, stoppedPtyIds: [] })
    const state = useAppStore.getState()
    const wasActive = !staysShown && state.activeWorktreeId === worktreeId
    const selectionBeforeSleep = wasActive ? captureWorkspaceSelection(state) : null
    // Why first: clearing the active workspace unmounts its panes, whose exits must not stamp activity.
    markWorktreeSleepIntent(worktreeId)
    if (wasActive) {
      const restoreSidebarPosition = preserveSidebarWorktreePosition(worktreeId)
      state.setActiveWorktree(null)
      restoreSidebarPosition()
    }
    if (!options.keepBrowserTabs && !staysShown) {
      state.shutdownWorktreeBrowsers(worktreeId)
    }
    let settle!: (stop: HostTerminalStop) => void
    const hostStop = new Promise<HostTerminalStop>((resolve) => (settle = resolve))
    const teardown = withWorktreeSleepTeardown(worktreeId, () =>
      useAppStore.getState().shutdownWorktreeTerminals(worktreeId, {
        keepIdentifiers: true,
        hostStop
      })
    ).then(
      () => null,
      (error: unknown) => {
        console.warn('[sleep-worktree] panes kept awake', { worktreeId, error })
        return error instanceof Error ? error : new Error(String(error))
      }
    )
    followed.set(worktreeId, {
      settle,
      teardown,
      selectionBeforeSleep,
      stopWatchingReopen: staysShown ? () => {} : watchReopenDuringSleep(worktreeId)
    })
    return
  }
  const entry = followed.get(worktreeId)
  followed.delete(worktreeId)
  entry?.stopWatchingReopen()
  entry?.settle(
    notice.slept
      ? { failed: false, records: notice.records }
      : { failed: true, stoppedPtyIds: notice.stoppedPtyIds ?? [] }
  )
  return (entry?.teardown ?? Promise.resolve(null)).then((error) => {
    const state = useAppStore.getState()
    const reopened = !staysShown && state.activeWorktreeId === worktreeId
    if (staysShown || (notice.slept && reopened)) {
      // Reopened before the sleep committed: its activation saw terminals still listed, so remount dead tabs now.
      // A tab window does so after a failed sleep too: no reselection revives the terminals that did stop.
      useAppStore.setState((current) => {
        const isWakeable = (tab: { id: string }): boolean =>
          !tabHasLivePty(current.ptyIdsByTabId, tab.id)
        if (!(current.tabsByWorktree[worktreeId] ?? []).some(isWakeable)) {
          return current
        }
        return markWorktreeTabsForActivationSpawn(current, worktreeId, {
          isWakeable,
          bumpGeneration: true
        })
      })
    }
    // A failed sleep leaves the workspace awake and retryable; one the user reopened is theirs.
    if (!notice.slept || reopened) {
      clearWorktreeSleepIntent(worktreeId)
    }
    if (!notice.slept && entry?.selectionBeforeSleep && state.activeWorktreeId === null) {
      restoreWorkspaceSelection(state, entry.selectionBeforeSleep)
    }
    if (error && options.reportTeardownFailure) {
      throw error
    }
  })
}

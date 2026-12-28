import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  captureWorkspaceSelection,
  restoreWorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'
import type { WorkspaceSelection } from '@/lib/workspace/ownership/active-workspace-host'
import { isTabWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  clearPaneSleepingInView,
  clearWorktreeSleepIntent,
  isPaneSleepingInView,
  markPaneSleepingInView,
  markWorktreeSleepIntent,
  withWorktreeSleepTeardown
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { notePanesPausedInView } from '@/lib/workspace/sleep/move-paused-view'
import { noteWorkspaceSleepStarted } from '@/lib/workspace/sleep/workspace-sleep-cause'
import { preserveSidebarWorktreePosition } from './sleep-worktree-sidebar-position'
import { markWorktreeTabsForActivationSpawn } from '@/store/slices/tabs/worktree-terminal-tab-respawn'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { toastWorkspaceSleepOutcome } from './sleep-worktree-flow'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { HostTerminalStop } from '@/store/terminals/terminal-actions'
import type { WorkspaceSleepNotice } from '../../../../../../shared/workspace/lifecycle/workspace-sleep'

type FollowedSleep = {
  settle: (stop: HostTerminalStop) => void
  stopWatchingReopen: () => void
  teardown: Promise<Error | null>
  /** The selection to put back if the sleep fails and the user picked nothing meanwhile. */
  selectionBeforeSleep: WorkspaceSelection | null
  /** By tab, the panes this sleep put to sleep in a tab window, which keeps showing them. */
  paneKeysInView: Map<string, string[]>
  /** The tabs with a live terminal when the sleep began, as they were then. */
  runningTabs: Map<string, RunningTab>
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

/** Marks every pane of a tab the sleep stops, since the whole tab remounts once it ends. */
function markRunningTabsSleepingInView(worktreeId: string): Map<string, string[]> {
  const state = useAppStore.getState()
  const paneKeysByTabId = new Map<string, string[]>()
  for (const { id } of state.tabsByWorktree[worktreeId] ?? []) {
    if (tabHasLivePty(state.ptyIdsByTabId, id)) {
      const paneKeys = collectLeafIds(state.terminalLayoutsByTabId[id]?.root)
        .map((leafId) => makePaneKey(id, leafId))
        .filter((paneKey) => !isPaneSleepingInView(paneKey))
      paneKeysByTabId.set(id, paneKeys)
      paneKeys.forEach(markPaneSleepingInView)
    }
  }
  forgetSleepOfLeavingTabs(worktreeId, paneKeysByTabId)
  return paneKeysByTabId
}

/** A tab that leaves this window may wake elsewhere, so it must not come back still marked asleep. */
function forgetSleepOfLeavingTabs(
  worktreeId: string,
  paneKeysByTabId: ReadonlyMap<string, readonly string[]>
): void {
  const watched = new Map(paneKeysByTabId)
  if (watched.size === 0) {
    return
  }
  const unsubscribe = subscribeAppStoreKeys(['tabsByWorktree'], () => {
    const shown = new Set(useAppStore.getState().tabsByWorktree[worktreeId]?.map((tab) => tab.id))
    for (const [tabId, paneKeys] of watched) {
      if (!shown.has(tabId)) {
        paneKeys.forEach(clearPaneSleepingInView)
      }
      if (!paneKeys.some(isPaneSleepingInView)) {
        watched.delete(tabId)
      }
    }
    if (watched.size === 0) {
      unsubscribe()
    }
  })
}

type RunningTab = { generation: number; ptyIds: readonly string[] }

function runningTabsOf(worktreeId: string): Map<string, RunningTab> {
  const { tabsByWorktree, ptyIdsByTabId } = useAppStore.getState()
  return new Map(
    (tabsByWorktree[worktreeId] ?? [])
      .filter((tab) => tabHasLivePty(ptyIdsByTabId, tab.id))
      .map((tab) => [tab.id, { generation: tab.generation ?? 0, ptyIds: ptyIdsByTabId[tab.id] }])
  )
}

/**
 * A shown workspace starts its stopped terminals again, however the sleep ended: activating it while
 * they were still listed as running did not, nor does it when others still run. A split tab remounts
 * whole, and its panes that still run attach again.
 * Only what this sleep stopped, since a tab that had ended before must stay ended; `allDead` lifts that.
 */
function remountStoppedTabs(
  worktreeId: string,
  running: ReadonlyMap<string, RunningTab> | undefined,
  allDead: boolean
): void {
  if (!isTabWindow() && useAppStore.getState().activeWorktreeId !== worktreeId) {
    return
  }
  useAppStore.setState((current) => {
    const isWakeable = (tab: { id: string; generation?: number }): boolean => {
      if (allDead) {
        return !tabHasLivePty(current.ptyIdsByTabId, tab.id)
      }
      const before = running?.get(tab.id)
      const live = current.ptyIdsByTabId[tab.id] ?? []
      return (
        // A newer generation was remounted already.
        before?.generation === (tab.generation ?? 0) &&
        before.ptyIds.some((ptyId) => !live.includes(ptyId))
      )
    }
    if (!(current.tabsByWorktree[worktreeId] ?? []).some(isWakeable)) {
      return current
    }
    return markWorktreeTabsForActivationSpawn(current, worktreeId, {
      isWakeable,
      bumpGeneration: true
    })
  })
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
    const runningTabs = runningTabsOf(worktreeId)
    const selectionBeforeSleep = wasActive ? captureWorkspaceSelection(state) : null
    // Why first: clearing the active workspace unmounts its panes, whose exits must not stamp activity.
    markWorktreeSleepIntent(worktreeId)
    const paneKeysInView = staysShown
      ? markRunningTabsSleepingInView(worktreeId)
      : new Map<string, string[]>()
    if (notice.projectMovePauseId !== undefined) {
      notePanesPausedInView(worktreeId, paneKeysInView)
    }
    if (wasActive) {
      const restoreSidebarPosition = preserveSidebarWorktreePosition(worktreeId)
      state.setActiveWorktree(null)
      restoreSidebarPosition()
    }
    if (!options.keepBrowserTabs && !staysShown) {
      state.shutdownWorktreeBrowsers(worktreeId, { keepPairedDesktopTabs: true })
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
      paneKeysInView,
      runningTabs,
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
      : {
          failed: true,
          stoppedPtyIds: notice.stoppedPtyIds ?? [],
          stoppedHosts: notice.stoppedHosts
        }
  )
  return (entry?.teardown ?? Promise.resolve(null)).then((error) => {
    const state = useAppStore.getState()
    const reopened = !staysShown && state.activeWorktreeId === worktreeId
    if (!notice.slept) {
      entry?.paneKeysInView.forEach((paneKeys) => paneKeys.forEach(clearPaneSleepingInView))
    }
    // A failed sleep leaves the workspace awake and retryable; one the user reopened is theirs.
    // In a tab window only the panes it stopped stay asleep, so a terminal opened later starts.
    if (!notice.slept || reopened || staysShown) {
      clearWorktreeSleepIntent(worktreeId)
    }
    if (!notice.slept && entry?.selectionBeforeSleep && state.activeWorktreeId === null) {
      restoreWorkspaceSelection(state, entry.selectionBeforeSleep)
    }
    remountStoppedTabs(worktreeId, entry?.runningTabs, notice.slept && reopened)
    if (error && options.reportTeardownFailure) {
      throw error
    }
  })
}

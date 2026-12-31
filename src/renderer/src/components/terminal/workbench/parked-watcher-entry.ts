import { withUnadmittedMountTabIds } from '@/store/terminals/mounting/background-terminal-worktree-mount'
import { findActivityTerminalPortal } from '../../activity/terminal-portal/activity-terminal-portal'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import type { ParkedTerminalTabWatcherSyncEntry } from '../../terminal-pane/parking/output-watchers/terminal-parked-tab-watchers'
import type { TerminalColdActivationController } from '../workspace-mounting/terminal-cold-activation'
import { selectParkedEquivalentMountTabIds } from '../workspace-mounting/startup-terminal-tab-hold'
import type { TerminalWatcherInputSnapshot } from './terminal-watcher-input-snapshot'

type WorkspaceTabs = TerminalColdActivationController['tabsByWorktree'][string]
type ActivityPortals = TerminalWatcherInputSnapshot['activityTerminalPortals']

// Why shared: surfaces without watchable live tabs need no set of their own.
const NO_PARKED_TAB_IDS: ReadonlySet<string> = new Set()

export function entryWithoutParkedTabs(tabs: WorkspaceTabs): ParkedTerminalTabWatcherSyncEntry {
  return { tabs, parkedTabIds: NO_PARKED_TAB_IDS }
}

function isShownInActivity(portals: ActivityPortals, worktreeId: string, tabId: string): boolean {
  return findActivityTerminalPortal(portals, { worktreeId, tabId }) !== null
}

/** No pane is mounted: every tab a watcher can cover gets one, unless Activity shows its pane. */
export function unmountedWorkspaceWatcherEntry(
  workspaceId: string,
  tabs: WorkspaceTabs,
  portals: ActivityPortals
): ParkedTerminalTabWatcherSyncEntry {
  const coveredTabs = tabs.filter(
    (tab) =>
      canWatcherCoverParkedTerminalTab(workspaceId, tab) &&
      !isShownInActivity(portals, workspaceId, tab.id)
  )
  if (coveredTabs.length === 0) {
    return entryWithoutParkedTabs(tabs)
  }
  const parkedTabIds = new Set(coveredTabs.map((tab) => tab.id))
  // CLI-created live terminals have never mounted a pane to consume host title facts.
  return { tabs, parkedTabIds, restoreTitleOnStartTabIds: parkedTabIds }
}

/** The workspace is mounted, but parking or a deferred mount can leave tabs without a pane. */
export function mountedWorkspaceWatcherEntry(
  workspaceId: string,
  tabs: WorkspaceTabs,
  inputs: TerminalWatcherInputSnapshot,
  mount: {
    isMeasurable: boolean
    /** Null when every tab may mount. */
    admittedTabIds: ReadonlySet<string> | null
    activationDeferredTabIds: ReadonlySet<string> | undefined
  }
): ParkedTerminalTabWatcherSyncEntry {
  const parkedTabIds = new Set<string>()
  const isVisible =
    inputs.activeView === 'terminal' && workspaceId === inputs.renderedActiveWorktreeId
  const isParked =
    !isVisible && !mount.isMeasurable && inputs.effectiveParkedTerminalWorktreeIds.has(workspaceId)
  if (isParked) {
    for (const tab of tabs) {
      if (
        !isShownInActivity(inputs.activityTerminalPortals, workspaceId, tab.id) &&
        !inputs.evictionExemptTerminalTabIds.has(tab.id)
      ) {
        parkedTabIds.add(tab.id)
      }
    }
  }
  const heldTabIds = selectParkedEquivalentMountTabIds(
    mount.activationDeferredTabIds,
    inputs.startupTerminalTabHold,
    workspaceId
  )
  const deferredTabIds = withUnadmittedMountTabIds(heldTabIds, mount.admittedTabIds, tabs)
  if (!deferredTabIds) {
    return { tabs, parkedTabIds }
  }
  for (const tab of tabs) {
    if (
      deferredTabIds.has(tab.id) &&
      !parkedTabIds.has(tab.id) &&
      canWatcherCoverParkedTerminalTab(workspaceId, tab) &&
      !isShownInActivity(inputs.activityTerminalPortals, workspaceId, tab.id)
    ) {
      parkedTabIds.add(tab.id)
    }
  }
  return { tabs, parkedTabIds, restoreTitleOnStartTabIds: deferredTabIds }
}

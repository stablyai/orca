import { carryActivationAdmissionDrained } from './activation-deferred-tab-admission'
import { applyBackgroundMountTabRestriction } from './background-terminal-worktree-mount'
import { touchMountedWorktreeRecency } from './mounted-worktree-lru-eviction'
import type { AppState } from '../../../store/types'
import {
  isUnboundRestoredTerminalTab,
  shouldDeferHiddenRestoredTab,
  type UnboundRestoredTabState
} from './unbound-restored-terminal-tab'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

// Restrictions a grid view member owns; anything else came from another mount path, such as a prewarm lease.
const gridViewOwnedRestrictions = new WeakSet<ReadonlySet<string>>()

/**
 * The other grid view members are on screen too, so they mount every tab now instead of keeping a
 * hidden worktree's targeted background mounts. As in the active workspace, unbound saved tabs still
 * wait until shown (#39166).
 */
export function mountVisibleGridViewMembers(
  controller: Pick<
    TerminalParkingFoundation,
    | 'visibleWorkspaceIds'
    | 'renderedActiveWorktreeId'
    | 'tabsByWorktree'
    | 'backgroundMountTabIdsByWorktreeRef'
    | 'mountedWorktreeIdsRef'
    | 'activationDeferredMountTabIdsByWorktreeRef'
    | 'probeHoldsByWorktreeRef'
  >,
  storeState: UnboundRestoredTabState & Pick<AppState, 'terminalPaneStartsByPaneKey'>,
  shownTabIdsFor: (workspaceId: string) => ReadonlySet<string>
): void {
  const restrictions = controller.backgroundMountTabIdsByWorktreeRef.current
  const mountedWorktreeIds = controller.mountedWorktreeIdsRef.current
  for (const workspaceId of controller.visibleWorkspaceIds) {
    if (workspaceId === controller.renderedActiveWorktreeId) {
      continue
    }
    const memberTabs = controller.tabsByWorktree[workspaceId] ?? []
    const shownTabIds = shownTabIdsFor(workspaceId)
    const mountTabIds = memberTabs
      .filter((tab) => shownTabIds.has(tab.id) || !isUnboundRestoredTerminalTab(tab, storeState))
      .map((tab) => tab.id)
    // Before marking it mounted: an unrestricted mounted worktree is never narrowed afterwards.
    applyBackgroundMountTabRestriction(
      restrictions,
      mountedWorktreeIds,
      workspaceId,
      mountTabIds.length === memberTabs.length ? undefined : mountTabIds
    )
    // Why: a prewarm lease's undo deletes the restriction it installed. Owning a copy means a lease
    // released later leaves the member restricted, so its unbound saved tabs keep waiting.
    const restriction = restrictions.get(workspaceId)
    if (restriction && !gridViewOwnedRestrictions.has(restriction)) {
      const owned = new Set(restriction)
      carryActivationAdmissionDrained(restriction, owned)
      gridViewOwnedRestrictions.add(owned)
      restrictions.set(workspaceId, owned)
    }
    // As in the active workspace, a hidden tab whose saved session is still being probed waits for
    // the answer, so a sleeping pane never mounts empty. The hold delays only the view.
    const holds = controller.probeHoldsByWorktreeRef.current
    const waiting = holds.get(workspaceId)?.tabIds ?? new Set<string>()
    for (const tab of memberTabs) {
      if (shownTabIds.has(tab.id)) {
        waiting.delete(tab.id)
      } else if (
        !isUnboundRestoredTerminalTab(tab, storeState) &&
        shouldDeferHiddenRestoredTab(tab, storeState)
      ) {
        waiting.add(tab.id)
      }
    }
    if (waiting.size > 0 && !holds.has(workspaceId)) {
      holds.set(workspaceId, { tabIds: waiting })
    }
    mountedWorktreeIds.add(workspaceId)
    touchMountedWorktreeRecency(mountedWorktreeIds, workspaceId)
    controller.activationDeferredMountTabIdsByWorktreeRef.current.delete(workspaceId)
  }
}

import { carryActivationAdmissionDrained } from './activation-deferred-tab-admission'
import { applyBackgroundMountTabRestriction } from './background-terminal-worktree-mount'
import { touchMountedWorktreeRecency } from './mounted-worktree-lru-eviction'
import {
  isUnboundRestoredTerminalTab,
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
  >,
  storeState: UnboundRestoredTabState,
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
    mountedWorktreeIds.add(workspaceId)
    touchMountedWorktreeRecency(mountedWorktreeIds, workspaceId)
    controller.activationDeferredMountTabIdsByWorktreeRef.current.delete(workspaceId)
  }
}

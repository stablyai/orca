import type { AppState } from '../../../store/types'
import { applyBackgroundMountTabRestriction } from './background-terminal-worktree-mount'
import { touchMountedWorktreeRecency } from './mounted-worktree-lru-eviction'
import { isUnboundRestoredTerminalTab } from './unbound-restored-terminal-tab'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

/**
 * The other grid view members are on screen too, so they mount every tab now instead of keeping a
 * hidden worktree's targeted background mounts. As in the active workspace, unbound saved tabs still
 * wait until shown (#39166).
 */
export function mountVisibleGridViewMembers(
  controller: TerminalParkingFoundation,
  storeState: AppState,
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
    mountedWorktreeIds.add(workspaceId)
    touchMountedWorktreeRecency(mountedWorktreeIds, workspaceId)
    controller.activationDeferredMountTabIdsByWorktreeRef.current.delete(workspaceId)
  }
}

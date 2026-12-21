import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { SplitWorkspaceLayoutDeps } from './runtime-split-workspace-layout'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { WindowOwnershipState } from './window-ownership-state'

/** Only synthetic groups that still return into the owner's strip are local to the host. */
export function remoteLayoutView(
  state: WindowOwnershipState,
  ws: WorkspaceIdentity
): { layout: WorkspaceLayout; groupIds: ReadonlySet<string> } | undefined {
  const claimed = state.appliedGroups.get(ws)
  if (!claimed) {
    return undefined
  }
  const synthetic = new Map<string, string>()
  for (const [groupId, holder] of claimed) {
    const claims = state.claimsByWindow.get(holder)
    const claim = claims?.length === 1 ? claims[0] : undefined
    if (
      claim?.kind === 'group' &&
      claim.groupId === groupId &&
      claim.returnTo &&
      claim.returnTo.groupId !== groupId &&
      !claimed.has(claim.returnTo.groupId)
    ) {
      synthetic.set(groupId, claim.returnTo.groupId)
    }
  }
  if (synthetic.size === 0) {
    return undefined
  }
  const layout = state.readWorkspace(ws)
  if (!layout) {
    return undefined
  }
  const groupIds = new Set(layout.groups.map((group) => group.id))
  for (const [groupId, origin] of synthetic) {
    if (groupIds.has(origin)) {
      groupIds.delete(groupId)
    }
  }
  return groupIds.size === layout.groups.length ? undefined : { layout, groupIds }
}

export function remoteLayoutVisibility(
  deps: SplitWorkspaceLayoutDeps,
  command: WindowLayoutCommand,
  base: LayoutClientVisibility | undefined
): LayoutClientVisibility | undefined {
  if (!('workspace' in command)) {
    return base
  }
  const key = command.type === 'moveTabToWorkspace' ? command.toWorkspace : command.workspace
  const view = deps.ownership.groups.remoteView(deps.resolveWorkspace(key))
  if (!view) {
    return base
  }
  const shown = layoutGroupsVisibility(view.layout, view.groupIds)
  return {
    focusOtherWindows: false,
    tab: (tab) => shown.tab(tab) && (base?.tab(tab) ?? true),
    group: (id) => shown.group!(id) && (base?.group?.(id) ?? true)
  }
}

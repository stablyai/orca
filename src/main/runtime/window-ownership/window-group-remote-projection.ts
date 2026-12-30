import { hiddenRemoteLayoutReference } from './remote-layout-command-references'
import { openedTabElsewhere } from '#shared/window-ownership/window-group-layout-moves'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { SplitWorkspaceLayoutDeps } from './runtime-split-workspace-layout'
import type {
  WorkspaceLayout,
  WorkspaceLayoutModel
} from '#shared/workspace-layout/workspace-layout-model'
import type { WindowOwnershipState } from './window-ownership-state'

/** Only synthetic groups that still return into the owner's strip are local to the host. */
export function remoteLayoutView(
  state: WindowOwnershipState,
  ws: WorkspaceIdentity,
  layout?: WorkspaceLayout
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
  layout ??= state.readWorkspace(ws)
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
): LayoutClientVisibility {
  const resolve = (model?: WorkspaceLayoutModel): LayoutClientVisibility => {
    if (!deps.ownership.groups.hasTabWindows()) {
      return base ?? { tab: () => true }
    }
    type View = { layout: WorkspaceLayout; shown: LayoutClientVisibility } | undefined
    const views = new Map<string, View>()
    const hiddenTabs = new Map<string, Set<string>>()
    function viewOf(key: string): View {
      if (views.has(key)) {
        return views.get(key)
      }
      const view = deps.ownership.groups.remoteView(
        key,
        deps.resolveWorkspace,
        model?.workspaces[key]
      )
      const result = view && {
        layout: view.layout,
        shown: layoutGroupsVisibility(view.layout, view.groupIds)
      }
      views.set(key, result)
      return result
    }
    const key =
      command.type === 'renameTabs'
        ? undefined
        : command.type === 'moveTabToWorkspace'
          ? command.toWorkspace
          : command.workspace
    const destination = key && viewOf(key)
    return {
      ...base,
      tab: (tab) => (!destination || destination.shown.tab(tab)) && (base?.tab(tab) ?? true),
      group: destination
        ? (id) => destination.shown.group!(id) && (base?.group?.(id) ?? true)
        : base?.group,
      validate: (current, result) => {
        if (!result && (current.type === 'openEditorTab' || current.type === 'openRoomTab')) {
          const view = viewOf(current.workspace)
          // A hidden file or room must not be opened again in its return strip.
          if (view && openedTabElsewhere(view.layout, current, view.shown.tab)) {
            return 'tab_not_found'
          }
        }
        return hiddenRemoteLayoutReference(
          result ?? current,
          result && current.type === 'moveTabToWorkspace' ? current.toWorkspace : current.workspace,
          viewOf,
          hiddenTabs
        )
      }
    }
  }
  return { ...resolve(), resolve }
}

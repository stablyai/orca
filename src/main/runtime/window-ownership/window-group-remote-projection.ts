import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  layoutGroupsVisibility,
  type LayoutClientVisibility
} from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { SplitWorkspaceLayoutDeps } from './runtime-split-workspace-layout'
import type {
  WorkspaceLayout,
  WorkspaceLayoutModel
} from '../../../shared/workspace-layout/workspace-layout-model'
import type { WindowOwnershipState } from './window-ownership-state'

const VISIBILITY_COMMANDS: ReadonlySet<WindowLayoutCommand['type']> = new Set([
  'createTerminalTab',
  'openEditorTab',
  'openSimulatorTab',
  'openBrowserTab',
  'openAgentSessionTab',
  'openRoomTab',
  'movePaneToNewTab',
  'moveTabToWorkspace',
  'moveTab',
  'moveTabs',
  'setGroupRatios',
  'splitGroup',
  'createEmptyGroup',
  'applyDefaultTabs'
])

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
): LayoutClientVisibility | undefined {
  if (!('workspace' in command) || !VISIBILITY_COMMANDS.has(command.type)) {
    return base
  }
  const forWorkspace = (key: string, model?: WorkspaceLayoutModel) => {
    const view = deps.ownership.groups.remoteView(
      deps.resolveWorkspace(key),
      model?.workspaces[key]
    )
    if (!view) {
      return base
    }
    const shown = layoutGroupsVisibility(view.layout, view.groupIds)
    return {
      focusOtherWindows: false,
      tab: (tab) => shown.tab(tab) && (base?.tab(tab) ?? true),
      group: (id) => shown.group!(id) && (base?.group?.(id) ?? true)
    } satisfies LayoutClientVisibility
  }
  const resolve = (model?: WorkspaceLayoutModel): LayoutClientVisibility | undefined => {
    const destination = forWorkspace(
      command.type === 'moveTabToWorkspace' ? command.toWorkspace : command.workspace,
      model
    )
    const source = command.type === 'moveTabToWorkspace' && forWorkspace(command.workspace, model)
    return source
      ? { ...destination, tab: destination?.tab ?? (() => true), sourceTab: source.tab }
      : destination
  }
  return { ...(resolve() ?? { tab: () => true }), resolve }
}

import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktreeHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  isThreadHomeRequestOrGroup,
  THREAD_HOME_REQUEST
} from '../../../../../../shared/folder-workspaces/thread-home'
import { getVisibleSidebarHostIdSet } from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getProjectGroupHeaderKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { buildFolderWorkspaceRow } from '../../../../../../shared/sidebar-list/sections/row-builders'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

/** Named like a project group's heading, so collapse all and reveal treat it as one. */
export const NO_PROJECT_GROUP_KEY = getProjectGroupHeaderKey(THREAD_HOME_REQUEST)

/** Each computer's folder for threads without a project, while something is open in it. Main sends
 *  these without their project group, so no other heading lists them. Unified sidebar only. */
export function selectListedThreadHomes(
  state: Pick<
    AppState,
    | 'repos'
    | 'filterRepoIds'
    | 'visibleWorkspaceHostIds'
    | 'workspaceHostScope'
    | 'folderWorkspaces'
    | 'unifiedTabsByWorktree'
    | 'activeWorkspaceKey'
  >
): FolderWorkspace[] {
  // A saved filter may name only projects that are gone.
  if (state.repos.some(({ id }) => state.filterRepoIds.includes(id))) {
    return []
  }
  const hostIds = getVisibleSidebarHostIdSet(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  )
  return selectFolderWorkspaces(state).filter((folder) => {
    const key = folderWorkspaceKey(folder.id)
    return (
      isThreadHomeRequestOrGroup(folder.projectGroupId) &&
      !folder.isArchived &&
      hostIds?.has(getFolderWorkspaceWorktreeHostId(folder)) !== false &&
      (state.activeWorkspaceKey === key || (state.unifiedTabsByWorktree[key]?.length ?? 0) > 0)
    )
  })
}

/** The heading that ends the card list, with a card for each computer's threads. */
export function buildNoProjectRows(args: {
  homes: readonly FolderWorkspace[]
  draftCount: number
  label: string
  collapsedGroups: ReadonlySet<string>
  hostOptions: readonly { id: ExecutionHostId; label: string }[]
}): HostSectionRow[] {
  const { homes, label, collapsedGroups, hostOptions } = args
  return [
    {
      type: 'header',
      key: NO_PROJECT_GROUP_KEY,
      label,
      count: homes.length + args.draftCount,
      icon: { kind: 'project' }
    },
    ...(collapsedGroups.has(NO_PROJECT_GROUP_KEY) ? [] : homes).map((folder) => {
      const hostId = getFolderWorkspaceWorktreeHostId(folder)
      return buildFolderWorkspaceRow(
        {
          folderWorkspace: folder,
          projectGroup: {
            id: folder.projectGroupId,
            name: label,
            parentPath: null,
            parentGroupId: null,
            createdFrom: 'manual',
            tabOrder: 0,
            isCollapsed: false,
            color: null,
            createdAt: 0,
            updatedAt: 0
          }
        },
        0,
        undefined,
        {
          collapsedGroups,
          hostContextLabel:
            homes.length > 1 ? hostOptions.find(({ id }) => id === hostId)?.label : undefined
        }
      )
    })
  ]
}

import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import {
  folderWorkspaceToWorktree,
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktreeHostId
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getProjectGroupHeaderKey,
  PINNED_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceLaneKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-lanes'
import type {
  PinnedWorktreeDisplayPolicy,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import { getFolderWorkspaceHostId } from '../../../../../../shared/sidebar-list/hosts/folder-workspace-host-id'
import { NO_PROJECT_GROUP_KEY } from '../listing/no-project-rows'
import { getHostSectionCollapseKey } from '../../../../../../shared/sidebar-list/hosts/host-section-collapse'
import { resolveUniqueWorktreeOwnerEntry } from '@/lib/workspace/ownership/workspace-catalog-owner-index'

export function findFolderWorkspaceByKey(
  worktreeId: string,
  folderWorkspaces: readonly FolderWorkspace[],
  executionHostId?: ExecutionHostId | null
): FolderWorkspace | null {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type !== 'folder') {
    return null
  }
  return (
    folderWorkspaces.find(
      (workspace) =>
        workspace.id === scope.folderWorkspaceId &&
        (!executionHostId ||
          getFolderWorkspaceHostIdentity(workspace) ===
            composeWorktreeHostIdentity(executionHostId, worktreeId))
    ) ?? null
  )
}

export function findSidebarWorktree(
  worktrees: readonly Worktree[],
  worktreeId: string,
  executionHostId?: ExecutionHostId
): Worktree | null {
  if (!executionHostId) {
    return worktrees.find((row) => row.id === worktreeId) ?? null
  }
  const candidates = worktrees.filter((row) => row.id === worktreeId).map((owner) => ({ owner }))
  const match = resolveUniqueWorktreeOwnerEntry(candidates, executionHostId)
  return typeof match === 'string' ? null : match.owner
}

export function getKnownSidebarWorktreeById(
  worktreeId: string,
  worktreeMap: ReadonlyMap<string, Worktree>,
  folderWorkspaces: readonly FolderWorkspace[],
  worktrees?: readonly Worktree[],
  executionHostId?: ExecutionHostId | null
): Worktree | null {
  const workspaceId = normalizeWorkspaceSessionKeyToWorkspaceId(worktreeId)
  const ownerHostId = getExecutionHostIdFromWorktreeHostIdentity(worktreeId) ?? executionHostId
  const worktree = ownerHostId
    ? findSidebarWorktree(worktrees ?? [], workspaceId, ownerHostId)
    : worktreeMap.get(workspaceId)
  if (worktree) {
    return worktree
  }
  const folderWorkspace = findFolderWorkspaceByKey(workspaceId, folderWorkspaces, ownerHostId)
  return folderWorkspace ? folderWorkspaceToWorktree(folderWorkspace) : null
}

export function getFolderWorkspaceRevealGroupKeys(
  worktreeId: string,
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  options?: {
    groupBy?: WorktreeGroupBy
    pinnedDisplayPolicy?: PinnedWorktreeDisplayPolicy
    workspaceStatuses?: readonly WorkspaceStatusDefinition[]
    defaultHostId?: ExecutionHostId
    hostScopedGroups?: boolean
    executionHostId?: ExecutionHostId
    /** Only the Unified sidebar lists threads without a project. */
    unifiedSidebar?: boolean
  }
): string[] {
  const folderWorkspace = findFolderWorkspaceByKey(
    worktreeId,
    folderWorkspaces,
    options?.executionHostId
  )
  if (!folderWorkspace) {
    return []
  }
  if (options?.unifiedSidebar && isThreadHomeRequestOrGroup(folderWorkspace.projectGroupId)) {
    return [NO_PROJECT_GROUP_KEY, `host:${getFolderWorkspaceWorktreeHostId(folderWorkspace)}`]
  }

  const groupsById = new Map(
    projectGroups
      .filter(
        (group) =>
          !options?.executionHostId || getRepoExecutionHostId(group) === options.executionHostId
      )
      .map((group) => [group.id, group])
  )
  const owningGroup = groupsById.get(folderWorkspace.projectGroupId)
  if (
    folderWorkspace.isPinned &&
    options?.pinnedDisplayPolicy === 'single-location' &&
    owningGroup
  ) {
    if (!options.defaultHostId) {
      return [PINNED_GROUP_KEY]
    }
    const hostId = getFolderWorkspaceHostId(folderWorkspace, owningGroup, options.defaultHostId)
    return [
      options.hostScopedGroups
        ? getHostSectionCollapseKey(PINNED_GROUP_KEY, hostId)
        : PINNED_GROUP_KEY,
      `host:${hostId}`
    ]
  }
  // Resolve parents from the unfiltered last same-ID group copy, matching the hostless headers the sidebar renders.
  const renderedGroupsById = new Map(projectGroups.map((group) => [group.id, group]))
  const keys: string[] = []
  const seen = new Set<string>()
  let groupId: string | null = groupsById.has(folderWorkspace.projectGroupId)
    ? folderWorkspace.projectGroupId
    : null
  while (groupId && !seen.has(groupId)) {
    seen.add(groupId)
    const group = renderedGroupsById.get(groupId)
    if (!group) {
      break
    }
    keys.unshift(getProjectGroupHeaderKey(group.id))
    groupId = group.parentGroupId
  }

  // Non-repo modes hide folders behind lane/host headers; derive their reveal keys from the grouping function.
  if (options?.groupBy && options.groupBy !== 'repo' && owningGroup) {
    const laneKey = getFolderWorkspaceLaneKey(
      { folderWorkspace, projectGroup: owningGroup },
      options.groupBy,
      options.workspaceStatuses ?? []
    )
    keys.push(
      options.hostScopedGroups && options.defaultHostId
        ? getHostSectionCollapseKey(
            laneKey,
            getFolderWorkspaceHostId(folderWorkspace, owningGroup, options.defaultHostId)
          )
        : laneKey
    )
  }
  if (owningGroup && options?.defaultHostId) {
    keys.push(
      `host:${getFolderWorkspaceHostId(folderWorkspace, owningGroup, options.defaultHostId)}`
    )
  }
  return keys
}

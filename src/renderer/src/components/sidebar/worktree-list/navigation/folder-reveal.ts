import { indexHostProjectGroups } from '../../../../../../shared/sidebar-list/hosts/host-project-groups'
import { getFolderWorkspaceHostId as getCatalogFolderHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { isFolderLaneSectionKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-occurrences'
import type { WorktreeOccurrencePlan } from '../../../../../../shared/sidebar-list/lineage/worktree-occurrence-plan'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import {
  folderWorkspaceToWorktree,
  getFolderWorkspaceHostIdentity
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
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
import { getHostSectionCollapseKey } from '../../../../../../shared/sidebar-list/hosts/host-section-collapse'

function findFolderWorkspaceByKey(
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
    ? (worktrees?.find(
        (candidate) => candidate.id === workspaceId && candidate.hostId === ownerHostId
      ) ?? null)
    : worktreeMap.get(workspaceId)
  if (worktree) {
    return worktree
  }
  const folderWorkspace = findFolderWorkspaceByKey(workspaceId, folderWorkspaces, ownerHostId)
  return folderWorkspace ? folderWorkspaceToWorktree(folderWorkspace) : null
}

export function sidebarWorkspaceStillExists(
  worktreeId: string,
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly FolderWorkspace[],
  executionHostId?: ExecutionHostId
): boolean {
  if (
    worktrees.some(
      (worktree) =>
        worktree.id === worktreeId &&
        (!executionHostId || !worktree.hostId || worktree.hostId === executionHostId)
    )
  ) {
    return true
  }
  return findFolderWorkspaceByKey(worktreeId, folderWorkspaces, executionHostId) !== null
}

export function getFolderWorkspaceRevealGroupKeys(
  worktreeId: string,
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  options?: {
    occurrencePlan?: WorktreeOccurrencePlan<Worktree>
    groupBy?: WorktreeGroupBy
    pinnedDisplayPolicy?: PinnedWorktreeDisplayPolicy
    workspaceStatuses?: readonly WorkspaceStatusDefinition[]
    defaultHostId?: ExecutionHostId
    hostScopedGroups?: boolean
    executionHostId?: ExecutionHostId
  }
): string[] {
  const folderWorkspace = findFolderWorkspaceByKey(
    worktreeId,
    folderWorkspaces,
    options?.executionHostId
  )
  // A filtered folder can still have host-qualified ancestors from the full catalog.
  if (options?.occurrencePlan && parseWorkspaceKey(worktreeId)?.type === 'folder') {
    const host =
      options.executionHostId ??
      (folderWorkspace && getCatalogFolderHostId(folderWorkspace, projectGroups))
    const occurrence =
      host &&
      options.occurrencePlan.preferredByIdentity.get(composeWorktreeHostIdentity(host, worktreeId))
    if (occurrence) {
      const keys: string[] = []
      if (!isFolderLaneSectionKey(occurrence.sectionKey)) {
        keys.push(
          options.hostScopedGroups
            ? getHostSectionCollapseKey(occurrence.sectionKey, host)
            : occurrence.sectionKey
        )
      }
      for (let path = occurrence.sectionPath.parent; path; path = path.parent) {
        keys.unshift(path.key)
      }
      if (options.defaultHostId) {
        keys.push(`host:${host}`)
      }
      return keys
    }
  }
  if (!folderWorkspace) {
    return []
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
  const index = indexHostProjectGroups({
    projectGroups,
    defaultHostId: options?.defaultHostId ?? 'local',
    hostGroupCatalog: options?.hostScopedGroups ? projectGroups : undefined
  })
  const renderedGroupsById = new Map(index.groups.map((group) => [group.id, group]))
  const keys: string[] = []
  const seen = new Set<string>()
  let groupId: string | null = groupsById.has(folderWorkspace.projectGroupId)
    ? index.folderGroupId(folderWorkspace)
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
      folderWorkspace,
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

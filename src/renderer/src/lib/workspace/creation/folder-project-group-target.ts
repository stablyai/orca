import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'

export type FolderProjectGroupTarget = { projectGroupId: string; hostId: ExecutionHostId }

export function folderProjectGroupTarget(group: ProjectGroup): FolderProjectGroupTarget {
  return { projectGroupId: group.id, hostId: getRepoExecutionHostId(group) }
}

/** Require actionable hosts for folder selection, draft restore and retention of an existing pick. */
export function findActionableFolderProjectGroup({
  projectGroups,
  groupId,
  hostId,
  actionableHostIds
}: {
  projectGroups: readonly ProjectGroup[]
  groupId: string | null | undefined
  hostId: ExecutionHostId | null | undefined
  actionableHostIds: ReadonlySet<ExecutionHostId>
}): ProjectGroup | null {
  if (!groupId) {
    return null
  }
  let match: ProjectGroup | null = null
  for (const group of projectGroups) {
    if (group.id !== groupId || (hostId && getRepoExecutionHostId(group) !== hostId)) {
      continue
    }
    // A draft saved before host tracking cannot disambiguate two copies, even if one is offline.
    if (match) {
      return null
    }
    match = group
  }
  return match?.parentPath?.trim() && actionableHostIds.has(getRepoExecutionHostId(match))
    ? match
    : null
}

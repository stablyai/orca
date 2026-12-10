import { useMemo } from 'react'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'

const EMPTY_PROJECT_GROUP_MAP = new Map<string, ProjectGroup>()
const EMPTY_OWNER_HOST_MAP = new Map<string, ExecutionHostId | null>()

export function useProjectGroupHeaderMaps(projectGroups: readonly ProjectGroup[]): {
  projectGroupByIdForHeaderDrag: ReadonlyMap<string, ProjectGroup>
  projectGroupOwnerHostIdByGroupId: ReadonlyMap<string, ExecutionHostId | null>
} {
  const projectGroupByIdForHeaderDrag = useMemo(
    () =>
      projectGroups.length > 0
        ? new Map(projectGroups.map((group) => [group.id, group]))
        : EMPTY_PROJECT_GROUP_MAP,
    [projectGroups]
  )
  // Why: an id shared by two hosts has no single owner, so leave it unrouted rather than guess.
  const projectGroupOwnerHostIdByGroupId = useMemo(() => {
    if (projectGroups.length === 0) {
      return EMPTY_OWNER_HOST_MAP
    }
    const byGroupId = new Map<string, ExecutionHostId | null>()
    for (const group of projectGroups) {
      const hostId = getRepoExecutionHostId(group)
      const existing = byGroupId.get(group.id)
      byGroupId.set(group.id, existing === undefined || existing === hostId ? hostId : null)
    }
    return byGroupId
  }, [projectGroups])
  return { projectGroupByIdForHeaderDrag, projectGroupOwnerHostIdByGroupId }
}

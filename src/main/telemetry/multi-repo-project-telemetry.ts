import type { Project } from '../../shared/project/project-types'
import { bucketNestedRepoTelemetryCount } from '../../shared/telemetry/nested-repo-telemetry'
import type { MultiRepoProjectChangedAction } from '../../shared/telemetry/schemas/telemetry-repository-event-schemas'
import { track } from './client'
import { getCohortAtEmit } from './cohort-classifier'

export function projectMemberCount(
  project: Pick<Project, 'members' | 'sourceRepoIds'> | undefined
): number {
  if (!project) {
    return 0
  }
  const explicitCount = project.members?.length ?? 0
  if (explicitCount > 0) {
    return explicitCount
  }
  return project.sourceRepoIds.length > 0 ? 1 : 0
}

export function trackMultiRepoProjectChanged(
  action: MultiRepoProjectChangedAction,
  beforeCount: number,
  afterCount: number
): void {
  const addedCount = Math.max(0, afterCount - beforeCount)
  if (afterCount < 2 || (action === 'members_added' && addedCount <= 0)) {
    return
  }
  track('multi_repo_project_changed', {
    action,
    member_count_bucket: bucketNestedRepoTelemetryCount(afterCount),
    added_count_bucket: bucketNestedRepoTelemetryCount(addedCount),
    was_multi_repo: beforeCount >= 2,
    ...getCohortAtEmit()
  })
}

export function trackProjectMembersUpdate(
  before: Pick<Project, 'members' | 'sourceRepoIds'> | undefined
): (after: Pick<Project, 'members' | 'sourceRepoIds'> | null | undefined) => void {
  const beforeCount = projectMemberCount(before)
  return (after) => {
    if (after) {
      trackMultiRepoProjectChanged('members_added', beforeCount, projectMemberCount(after))
    }
  }
}

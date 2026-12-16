import { join } from 'node:path'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

/** Marks the hidden Assistants group; nothing is written there, since each assistant's folder is the user's. */
export function assistantsRootFolder(): string {
  return join(getProfileUserDataPath(), 'assistants')
}

export function isAssistantsProjectGroup(
  group: Pick<ProjectGroup, 'parentPath' | 'connectionId'>,
  root: string = assistantsRootFolder()
): boolean {
  return (
    !group.connectionId &&
    typeof group.parentPath === 'string' &&
    normalizeRuntimePathForComparison(group.parentPath) === normalizeRuntimePathForComparison(root)
  )
}

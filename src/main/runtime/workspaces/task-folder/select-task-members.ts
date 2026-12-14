import type { TaskFolderMemberModes } from '../../../../shared/project/task-folder/task-folder-types'
import type { ProjectMember } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

/** A submitted selection names exact Git members. A changed project must never silently expand it. */
export function selectTaskMembers(
  repo: Repo,
  members: readonly ProjectMember[] | undefined,
  selectedIds?: readonly string[],
  modes?: TaskFolderMemberModes
): readonly ProjectMember[] | undefined {
  if (selectedIds === undefined) {
    return members
  }
  if (!Array.isArray(selectedIds) || selectedIds.length === 0) {
    throw new Error('Select at least one repository for this workspace.')
  }
  const selected = new Set(selectedIds)
  const known = members?.filter((member) => member.kind === 'git' && selected.has(member.id))
  if (known?.length !== selected.size || selected.size !== selectedIds.length) {
    throw new Error(
      'The repository selection changed. Reopen the workspace dialog and choose repositories again.'
    )
  }
  const anchorPath = normalizeRuntimePathForComparison(repo.path)
  return members?.filter((member) => {
    if (member.kind !== 'git' || selected.has(member.id)) {
      return true
    }
    if (
      member.repoId === repo.id ||
      (member.sourcePath && normalizeRuntimePathForComparison(member.sourcePath) === anchorPath)
    ) {
      if (modes?.[member.id] === 'exclude') {
        return true
      }
      throw new Error('The initial repository is required for this workspace.')
    }
    return false
  })
}

import {
  additionalWorkspaceRepos,
  MAX_ADDITIONAL_WORKSPACE_REPOS
} from '../../../../shared/project/task-folder/additional-workspace-repos'
import type { ProjectMember } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

/** A submitted selection names exact Git members. A changed project must never silently expand it. */
export function selectTaskMembers(
  repo: Repo,
  members: readonly ProjectMember[] | undefined,
  selectedIds?: readonly string[]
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
      throw new Error('The initial repository is required for this workspace.')
    }
    return false
  })
}

export type TaskMemberSelection = {
  selectedGitMemberIds?: readonly string[]
  additionalRepoIds?: readonly string[]
}

export function resolveWorkspaceMembers(
  repo: Repo,
  project: { members?: readonly ProjectMember[] } | undefined,
  { selectedGitMemberIds, additionalRepoIds }: TaskMemberSelection,
  getRepos?: () => readonly Repo[]
): readonly ProjectMember[] | undefined {
  const members = selectTaskMembers(repo, project?.members, selectedGitMemberIds)
  if (additionalRepoIds === undefined) {
    return members
  }
  if (
    !project ||
    !Array.isArray(additionalRepoIds) ||
    additionalRepoIds.length === 0 ||
    additionalRepoIds.length > MAX_ADDITIONAL_WORKSPACE_REPOS
  ) {
    throw new Error('Choose additional repositories from the current project host.')
  }
  const available = additionalWorkspaceRepos(repo, project.members, getRepos?.() ?? [])
  const memberIds = new Set(project.members?.map((member) => member.id))
  memberIds.add(repo.id)
  const extras = additionalRepoIds.map((repoId) => {
    const candidate = available.find((entry) => entry.id === repoId)
    const id = `workspace-repo:${repoId}`
    if (!candidate || memberIds.has(id)) {
      throw new Error('An additional repository is no longer available. Choose repositories again.')
    }
    memberIds.add(id)
    return { id, kind: 'git' as const, repoId: candidate.id, displayName: candidate.displayName }
  })
  return [...(members ?? []), ...extras]
}

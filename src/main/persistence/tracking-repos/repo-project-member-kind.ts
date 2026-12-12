import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'

/** A Folder repo that became Git must not stay listed as a folder member of its projects. */
export function markRepoProjectMembersAsGit(
  projects: readonly Project[] | undefined,
  repo: Repo
): void {
  const hostId = getRepoExecutionHostId(repo)
  for (const project of projects ?? []) {
    for (const member of project.members ?? []) {
      if (
        member.repoId === repo.id &&
        member.kind === 'folder' &&
        (!member.sourceHostId || member.sourceHostId === hostId)
      ) {
        member.kind = 'git'
      }
    }
  }
}

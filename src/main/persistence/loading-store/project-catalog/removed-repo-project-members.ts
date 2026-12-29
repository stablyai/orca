import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Project, ProjectMember } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { applyProjectRecordUpdates } from '../../tracking-repos/project-record-mutations'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'

/** Members linked by id lose their path with the repo row, so they keep it as a member added from disk. */
export function bindProjectMembersToRepoPath(projects: readonly Project[], repo: Repo): void {
  const bindMember = (member: ProjectMember): ProjectMember => {
    if (member.repoId !== repo.id) {
      return member
    }
    const { repoId: _removedRepoId, ...kept } = member
    const defaultBaseBranch = member.defaultBaseBranch ?? repo.worktreeBaseRef
    return {
      ...kept,
      sourcePath: repo.path,
      sourceHostId: getRepoExecutionHostId(repo),
      ...(defaultBaseBranch ? { defaultBaseBranch } : {})
    }
  }
  for (const project of projects) {
    if (project.members?.some((member) => member.repoId === repo.id)) {
      applyProjectRecordUpdates(
        project,
        { members: project.members.map(bindMember) },
        bumpLocalWorktreeScanGeneration
      )
    }
  }
}

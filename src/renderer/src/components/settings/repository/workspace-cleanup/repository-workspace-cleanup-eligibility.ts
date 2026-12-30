import type { Project } from '#shared/project/project-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { repoOwnsWorktreeHost } from '@/store/repos/repo-host-identity'

function trimTrailingSeparators(value: string): string {
  return value.trim().replace(/[\\/]+$/, '')
}

export function isRepoEligibleForWorkspaceCleanupSettings(args: {
  repo: Pick<Repo, 'id' | 'kind' | 'path' | 'connectionId' | 'executionHostId'>
  project?: Pick<Project, 'members'> | null
  repoWorktrees?: readonly Pick<
    Worktree,
    | 'isMainWorktree'
    | 'taskFolderRoot'
    | 'taskFolderMembers'
    | 'hostId'
    | 'runtimeOwnerEnvironmentId'
  >[]
}): boolean {
  const { repo, project, repoWorktrees } = args
  if (!isFolderRepo(repo)) {
    return true
  }
  if (project?.members?.some((member) => member.kind === 'git')) {
    return true
  }
  const rootPath = trimTrailingSeparators(repo.path)
  return Boolean(
    repoWorktrees?.some((worktree) => {
      if (!repoOwnsWorktreeHost(repo, worktree) || worktree.isMainWorktree) {
        return false
      }
      const taskRoot = worktree.taskFolderRoot
        ? trimTrailingSeparators(worktree.taskFolderRoot)
        : ''
      return (
        Boolean(taskRoot) &&
        taskRoot !== rootPath &&
        Boolean(worktree.taskFolderMembers?.some((member) => member.kind === 'git'))
      )
    })
  )
}

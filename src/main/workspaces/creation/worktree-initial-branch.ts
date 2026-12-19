import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { CreateInitialBranchResult } from '../../../shared/worktree/create-types'
import { createInitialBranchCommit } from '../../git/repositories/unborn-repo-initial-branch'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import type { Store } from '../../persistence/loading-store/store'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import { refuseWslHostWindowsDrivePath } from '../../runtime/terminal/launch/wsl-host-windows-drive-guard'
import { resolveProjectPrimaryMembersForWorktree } from '../../runtime/workspaces/task-folder/project-worktree-companion-members'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { requireWorktreeCreateRoute } from './worktree-create-execution-host-route'

type InitialBranchStore = Parameters<typeof getLocalProjectWorktreeGitOptions>[0] & {
  getProjects?: Store['getProjects']
  getProjectHostSetups?: Store['getProjectHostSetups']
  getRepos?: Store['getRepos']
  getRepo: Store['getRepo']
}

type GitRepoTarget = {
  repoPath: string
  options: LocalGitExecOptions
}

export async function createInitialBranchForRepo(
  store: InitialBranchStore,
  repo: Repo,
  selectedGitMemberIds?: readonly string[]
): Promise<CreateInitialBranchResult> {
  // Reject nonlocal owners (SSH or paired runtimes) before reading or writing any local path.
  const route = requireWorktreeCreateRoute(repo)
  if (route.kind === 'ssh') {
    throw new SshHostNotServedError(route.connectionId)
  }
  assertWslMoveRepoWritable(store, repo)

  const targets: GitRepoTarget[] = []
  const seen = new Set<string>()
  const addTarget = (repoPath: string, options: LocalGitExecOptions): void => {
    const key = normalizeRuntimePathForComparison(repoPath)
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    targets.push({ repoPath, options })
  }

  const plan = resolveProjectPrimaryMembersForWorktree(store, repo, { selectedGitMemberIds })
  if (plan) {
    for (const member of [plan.anchor, ...plan.companions]) {
      if (member.kind !== 'git') {
        continue
      }
      const linkedRepo = member.repoId ? store.getRepo(member.repoId) : undefined
      addTarget(
        member.sourcePath,
        linkedRepo ? getLocalProjectWorktreeGitOptions(store, linkedRepo) : {}
      )
    }
  } else if (!isFolderRepo(repo)) {
    addTarget(repo.path, getLocalProjectWorktreeGitOptions(store, repo))
  }

  // Enforce WSL Windows-drive exclusion for every target before mutating any repository.
  for (const target of targets) {
    await refuseWslHostWindowsDrivePath(target.repoPath)
  }

  const branchNames: string[] = []
  for (const target of targets) {
    const result = await createInitialBranchCommit(target.repoPath, target.options)
    if (result.created && result.branchName) {
      branchNames.push(result.branchName)
    }
  }

  return {
    initializedCount: branchNames.length,
    branchNames
  }
}

import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import type { CreateWorktreeArgs } from '#shared/worktree/create-types'
import {
  BranchNamespaceConflictError,
  getBranchConflictKind,
  type BranchConflictKind
} from '../../git/refs/resolution/repo-branch-conflict'
import type { ProjectMultiMemberWorktreePlan } from '../../runtime/workspaces/task-folder/project-worktree-companion-members'
import { taskFolderBaseCandidates } from '../../runtime/workspaces/task-folder/task-folder-remote-base'

export type CompanionBranchRepo = {
  path: string
  gitOptions: { wslDistro?: string }
  baseCandidates: string[]
}

/** Git repos that will create the main repo's branch too; none when the caller named the branch. */
export function companionBranchRepos(
  plan: ProjectMultiMemberWorktreePlan | null,
  request: Pick<CreateWorktreeArgs, 'branchNameOverride' | 'memberBaseBranches'>
): CompanionBranchRepo[] {
  if (!plan || request.branchNameOverride) {
    return []
  }
  return plan.companions
    .filter((companion) => companion.kind === 'git')
    .map(({ memberId, sourcePath, defaultBaseBranch, defaultRemote }) => {
      const wslDistro = parseWslUncPath(sourcePath)?.distro
      return {
        path: sourcePath,
        gitOptions: wslDistro ? { wslDistro } : {},
        baseCandidates: taskFolderBaseCandidates(
          request.memberBaseBranches?.[memberId]?.trim() || defaultBaseBranch,
          defaultRemote?.trim() || 'origin'
        )
      }
    })
}

/** Never rejects: a blocking parent branch is returned, and an unreadable repo counts as free. */
export async function findCompanionBranchConflict(
  repos: readonly CompanionBranchRepo[],
  branchName: string
): Promise<BranchConflictKind | BranchNamespaceConflictError | null> {
  const conflicts = await Promise.all(
    repos.map(({ path, gitOptions, baseCandidates }) =>
      getBranchConflictKind(
        path,
        branchName,
        // Starting from the remote branch of the same name continues it.
        baseCandidates.find((base) => base.endsWith(`/${branchName}`)),
        gitOptions
      ).catch((error: unknown) =>
        // Creating the companion checkout reports a broken repo with its own error.
        error instanceof BranchNamespaceConflictError ? error : null
      )
    )
  )
  return conflicts.find((conflict) => conflict !== null) ?? null
}

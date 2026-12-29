import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { Repo } from '../../../shared/repository/repo-types'
import type { UsageWorktreeRef } from './usage-worktree-metadata'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'

export function getUsageWorktreeFingerprint(
  worktreesByRepo: Map<string, UsageWorktreeRef[]>
): string {
  const rows = [...worktreesByRepo.entries()]
    .flatMap(([repoId, worktrees]) =>
      worktrees.map((worktree) =>
        JSON.stringify({
          repoId,
          worktreeId: worktree.worktreeId,
          path: worktree.path,
          displayName: worktree.displayName,
          // Revisit sources attributed under the old case-insensitive WSL keys once.
          wslPathVersion: isWslUncPath(worktree.path) ? 2 : undefined
        })
      )
    )
    .sort()
  return JSON.stringify(rows)
}

export function createWorktreeRefs(
  repos: readonly Pick<Repo, 'id'>[],
  worktreesByRepo: Map<string, { path: string; worktreeId: string; displayName: string }[]>
): UsageScanWorktreeRef[] {
  const refs: UsageScanWorktreeRef[] = []
  for (const repo of repos) {
    for (const worktree of worktreesByRepo.get(repo.id) ?? []) {
      refs.push({
        repoId: repo.id,
        worktreeId: worktree.worktreeId,
        path: worktree.path,
        displayName: worktree.displayName
      })
    }
  }
  return refs
}

import type { Repo } from '../../../shared/repository/repo-types'
import type { UsageWorktreeRef } from './usage-worktree-metadata'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'

export function getUsageWorktreeFingerprint(
  worktreesByRepo: Map<string, UsageWorktreeRef[]>
): string {
  return getUsageScanWorktreeFingerprint(
    [...worktreesByRepo].flatMap(([repoId, rows]) => rows.map((row) => ({ ...row, repoId })))
  )
}

export function getUsageScanWorktreeFingerprint(
  worktrees: readonly UsageScanWorktreeRef[]
): string {
  return JSON.stringify(
    worktrees
      .map(({ repoId, worktreeId, path, displayName, canonicalPath }) =>
        JSON.stringify({ repoId, worktreeId, path, displayName, canonicalPath })
      )
      .sort()
  )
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

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { Repo } from '../../../shared/repository/repo-types'
import type { UsageWorktreeRef } from './usage-worktree-metadata'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'

const worktreeRowSchema = lazyZodSchema(() =>
  z.object({
    repoId: z.string(),
    worktreeId: z.string(),
    path: z.string(),
    canonicalPath: z.string().nullish(),
    targetUnavailable: z.literal(true).optional(),
    displayName: z.string()
  })
)
const fingerprintSchema = lazyZodSchema(() => z.array(z.string()))

type FingerprintWorktree = UsageScanWorktreeRef & { targetUnavailable?: true }

export function parseWorktreeFingerprintRows(
  fingerprint: string | null
): Map<string, FingerprintWorktree> | null {
  if (fingerprint === null) {
    return null
  }
  try {
    const rows = fingerprintSchema.safeParse(JSON.parse(fingerprint))
    if (!rows.success) {
      return null
    }
    const parsed = new Map<string, FingerprintWorktree>()
    for (const row of rows.data) {
      const worktree = worktreeRowSchema.safeParse(JSON.parse(row))
      if (!worktree.success) {
        return null
      }
      parsed.set(row, worktree.data)
    }
    return parsed
  } catch {
    return null
  }
}

export function getUsageWorktreeFingerprint(
  worktreesByRepo: Map<string, UsageWorktreeRef[]>
): string {
  return getUsageScanWorktreeFingerprint(
    [...worktreesByRepo].flatMap(([repoId, rows]) => rows.map((row) => ({ ...row, repoId })))
  )
}

export function getUsageScanWorktreeFingerprint(
  worktrees: readonly UsageScanWorktreeRef[],
  unavailableTargets?: ReadonlySet<string>
): string {
  return JSON.stringify(
    worktrees
      .map(({ repoId, worktreeId, path, displayName, canonicalPath }) =>
        JSON.stringify({
          repoId,
          worktreeId,
          path,
          displayName,
          canonicalPath,
          targetUnavailable: unavailableTargets?.has(worktreeId) || undefined
        })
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

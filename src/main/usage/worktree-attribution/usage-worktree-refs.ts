import { isPlainRecord } from '#shared/validation/plain-record'
import type { Repo } from '../../../shared/repository/repo-types'
import type { UsageWorktreeRef } from './usage-worktree-metadata'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'

type FingerprintWorktree = UsageScanWorktreeRef & { targetUnavailable?: true }

function parseWorktreeRow(raw: unknown): FingerprintWorktree | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const { repoId, worktreeId, path, displayName, canonicalPath, targetUnavailable } = raw
  if (
    typeof repoId !== 'string' ||
    typeof worktreeId !== 'string' ||
    typeof path !== 'string' ||
    typeof displayName !== 'string' ||
    (canonicalPath != null && typeof canonicalPath !== 'string') ||
    (targetUnavailable !== undefined && targetUnavailable !== true)
  ) {
    return null
  }
  const row: FingerprintWorktree = { repoId, worktreeId, path, displayName }
  if (canonicalPath !== undefined) {
    row.canonicalPath = canonicalPath
  }
  if (targetUnavailable === true) {
    row.targetUnavailable = true
  }
  return row
}

export function parseWorktreeFingerprintRows(
  fingerprint: string | null
): Map<string, FingerprintWorktree> | null {
  if (fingerprint === null) {
    return null
  }
  try {
    const rows: unknown = JSON.parse(fingerprint)
    if (!Array.isArray(rows)) {
      return null
    }
    const parsed = new Map<string, FingerprintWorktree>()
    for (const row of rows) {
      if (typeof row !== 'string') {
        return null
      }
      const worktree = parseWorktreeRow(JSON.parse(row))
      if (!worktree) {
        return null
      }
      parsed.set(row, worktree)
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

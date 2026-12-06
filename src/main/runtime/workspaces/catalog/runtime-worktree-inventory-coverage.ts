import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  WORKTREE_COVERAGE_MAX_BYTES,
  WORKTREE_COVERAGE_MAX_ENTRIES,
  WORKTREE_COVERAGE_MAX_KEY_BYTES,
  type WorktreeCatalogCoverage,
  type WorktreeInventoryOutcome
} from '../../../../shared/worktree/catalog/worktree-catalog-coverage'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'

export type ResolvedRepoInventory = ReadonlyMap<
  string,
  { path: string; outcome: WorktreeInventoryOutcome }
>

export function resolvedRepoInventory(
  repos: readonly Repo[],
  scans: readonly { inventory: WorktreeInventoryOutcome }[]
): ResolvedRepoInventory {
  const inventory = new Map<string, { path: string; outcome: WorktreeInventoryOutcome }>()
  repos.forEach((repo, index) => {
    const key = getRepoHostIdentity(repo)
    inventory.set(key, {
      path: repo.path,
      outcome: inventory.has(key) ? 'unobserved' : (scans[index]?.inventory ?? 'unobserved')
    })
  })
  return inventory
}

/** Compare the catalog scan to the registrations visible to this listing, including zero-row repos. */
export function worktreeInventoryCoverage(
  inventory: ResolvedRepoInventory | undefined,
  repos: readonly Repo[],
  rows: readonly RuntimeWorktreePsSummary[]
): WorktreeCatalogCoverage {
  const outcomes = new Map<string, WorktreeInventoryOutcome>()
  const keysByRepo = new Map<string, string | null>()
  const registrations = new Map<string, Repo>()
  for (const repo of repos) {
    const key = getRepoHostIdentity(repo)
    const scan = inventory?.get(key)
    outcomes.set(key, scan?.path === repo.path ? scan.outcome : 'unobserved')
    keysByRepo.set(repo.id, keysByRepo.has(repo.id) ? null : key)
    registrations.set(key, repo)
  }
  for (const row of rows) {
    if (row.workspaceKind === 'folder-workspace') {
      const hostId = row.hostId ?? LOCAL_EXECUTION_HOST_ID
      const key = getRepoHostIdentityForParts(row.repoId, hostId)
      if (!outcomes.has(key)) {
        outcomes.set(key, hostId === LOCAL_EXECUTION_HOST_ID ? 'current' : 'last-stored')
      }
      continue
    }
    const key = row.hostId
      ? getRepoHostIdentityForParts(row.repoId, row.hostId)
      : keysByRepo.get(row.repoId)
    if (!key || !outcomes.has(key)) {
      outcomes.set(key ?? `host:${row.hostId ?? 'local'}`, 'omitted')
    }
  }
  const coverage: WorktreeCatalogCoverage = {
    current: [],
    lastStored: [],
    unknown: [],
    registrations: [],
    overflow: false
  }
  let bytes = Buffer.byteLength(JSON.stringify(coverage))
  const append = <T>(entries: T[], entry: T, key: string): void => {
    const cost = Buffer.byteLength(JSON.stringify(entry)) + 1
    if (
      entries.length >= WORKTREE_COVERAGE_MAX_ENTRIES ||
      Buffer.byteLength(key) > WORKTREE_COVERAGE_MAX_KEY_BYTES ||
      bytes + cost > WORKTREE_COVERAGE_MAX_BYTES
    ) {
      coverage.overflow = true
      return
    }
    entries.push(entry)
    bytes += cost
  }
  for (const key of [...outcomes.keys()].sort()) {
    const outcome = outcomes.get(key)!
    const registration = registrations.get(key)
    if (registration) {
      const entry = [
        key,
        registration.path,
        registration.projectGroupId ?? null,
        registration.displayName
      ] satisfies WorktreeCatalogCoverage['registrations'][number]
      if (
        entry.some(
          (field) => field !== null && Buffer.byteLength(field) > WORKTREE_COVERAGE_MAX_KEY_BYTES
        )
      ) {
        coverage.overflow = true
      } else {
        append(coverage.registrations, entry, key)
      }
    }
    if (outcome === 'current') {
      append(coverage.current, key, key)
    } else if (outcome === 'last-stored') {
      append(coverage.lastStored, key, key)
    } else {
      append(coverage.unknown, [key, outcome], key)
    }
  }
  return coverage
}

import {
  splitWorktreeIdForFilesystem,
  composeWorktreeId,
  worktreeIdentityKey
} from '../../../../shared/worktree/id'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  getConnectedWorktreeLineageIds,
  projectResolvedWorktreeLineage
} from '../../../../shared/worktree/lineage/resolved-worktree-lineage'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import {
  projectRepoWorktreeRows,
  scanRepoWorktreeRows,
  stampRepoWorktreeRows,
  type RepoWorktreeRow,
  type RepoWorktreeRowDeps,
  type RepoWorktreeRowsScan
} from './repo-worktree-row-resolution'

type OwnerRead = {
  scan: RepoWorktreeRowsScan | null
  metaById: Record<string, WorktreeMeta>
  stamped: Map<string, WorktreeMeta>
  ownedMeta: Map<string, WorktreeMeta | undefined>
}

/** Owner repos already scanned and stamped by one batch of id lookups, so each repo's rows are read
 *  once per batch instead of once per id. Lives only as long as its batch. */
export type ScopedWorktreeReads = Map<string, Promise<OwnerRead>>

export function createScopedWorktreeReads(): ScopedWorktreeReads {
  return new Map()
}

type ScopedRepoOwners = ReturnType<typeof createRepoRowExecutionHostLookup<Repo>>
const scopedRepoOwnersByReads = new WeakMap<ScopedWorktreeReads, ScopedRepoOwners>()

export function peekScopedRepoOwners(
  reads: ScopedWorktreeReads | undefined
): ScopedRepoOwners | undefined {
  return reads ? scopedRepoOwnersByReads.get(reads) : undefined
}

export function readScopedRepoOwners(
  store: Pick<RepoWorktreeRowDeps['store'], 'getRepos'>,
  reads?: ScopedWorktreeReads
): ScopedRepoOwners {
  if (!reads) {
    return createRepoRowExecutionHostLookup(store.getRepos())
  }
  let owners = scopedRepoOwnersByReads.get(reads)
  if (!owners) {
    owners = createRepoRowExecutionHostLookup(store.getRepos())
    scopedRepoOwnersByReads.set(reads, owners)
  }
  return owners
}

async function readOwner(
  deps: RepoWorktreeRowDeps,
  repo: Repo,
  ownerCount: number
): Promise<OwnerRead> {
  const { store } = deps
  const scan = isFolderRepo(repo)
    ? null
    : await scanRepoWorktreeRows(
        deps,
        repo,
        resolveLocalProjectRuntimesForRepos(store, [repo]),
        ownerCount
      )
  if (scan?.ok) {
    adoptUnicodeVariantWorktreeMeta(store, repo, scan.worktrees)
  }
  const metaById = store.getAllWorktreeMeta() ?? {}
  return { scan, metaById, stamped: new Map(), ownedMeta: new Map() }
}

/** Resolve one id through its host owner and lineage repos; ambiguous ownership returns null for fleet fallback. */
export async function resolveScopedWorktreeIdRow(
  deps: RepoWorktreeRowDeps,
  worktreeId: string,
  requiredHostId?: ExecutionHostId,
  reads?: ScopedWorktreeReads
): Promise<RepoWorktreeRow | null> {
  const { store } = deps
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  if (!parsed?.repoId || !parsed.worktreePath) {
    return null
  }
  const repoOwners = readScopedRepoOwners(store, reads)
  const owners = repoOwners
    .rowsFor(parsed.repoId)
    .filter(
      (repo) =>
        repo.id === parsed.repoId &&
        (requiredHostId === undefined || getRepoExecutionHostId(repo) === requiredHostId)
    )
  // Only fleet scans disambiguate multiple unqualified owners; scoped lookup must not guess.
  if (owners.length !== 1) {
    return null
  }
  const repo = owners[0]
  const ownerCount = repoOwners.rowsFor(repo.id).length
  const readKey = `${getRepoExecutionHostId(repo)}\0${repo.id}`
  let ownerRead = reads?.get(readKey)
  if (!ownerRead) {
    ownerRead = readOwner(deps, repo, ownerCount)
    reads?.set(readKey, ownerRead)
  }
  const owner = await ownerRead
  const { scan: ownerScan, metaById, stamped: ownerStamped, ownedMeta: ownerOwned } = owner
  // Accept one normalized equivalent id; multiple path matches remain ambiguous (#16243).
  const comparisonKey = worktreeIdentityKey(worktreeId)
  const equivalentIds = new Set(
    ownerScan ? (scanRowIndex(repo, ownerScan.worktrees).byIdentity.get(comparisonKey) ?? []) : []
  )
  const projectOwner = (ids: ReadonlySet<string>): RepoWorktreeRow[] => {
    const missing = new Set([...ids].filter((id) => !ownerStamped.has(id) && !ownerOwned.has(id)))
    if (ownerScan && missing.size > 0) {
      const sub = scanRowsWithIds(repo, ownerScan, missing)
      for (const [id, m] of stampRepoWorktreeRows(
        deps,
        repo,
        sub,
        metaById,
        ownerCount,
        ownerOwned,
        false
      )) {
        ownerStamped.set(id, m)
      }
    }
    const kept = scanRowsWithIds(repo, ownerScan, ids)
    return projectRepoWorktreeRows(deps, repo, kept, metaById, ownerCount, ownerStamped, ownerOwned)
  }
  const candidates = projectOwner(equivalentIds)
  const exact = candidates.find((worktree) => worktree.id === worktreeId)
  const equivalent = candidates.filter(
    (worktree) => worktreeIdentityKey(worktree.id) === comparisonKey
  )
  const target = exact ?? (equivalent.length === 1 ? equivalent[0] : null)
  if (!target) {
    return null
  }
  const lineageById = store.getAllWorktreeLineage?.() ?? {}
  const relatedIds = getConnectedWorktreeLineageIds([target.id], lineageById)
  // Each repo reads only its own lineage ids, so a component spanning many repos isn't read once per repo.
  const relatedIdsByRepo = new Map<string, Set<string>>()
  for (const id of relatedIds) {
    const repoId = splitWorktreeIdForFilesystem(id)?.repoId
    if (repoId !== undefined) {
      relatedIdsByRepo.set(repoId, (relatedIdsByRepo.get(repoId) ?? new Set()).add(id))
    }
  }
  // Lineage links only rows in the target's connected component, so other rows cannot change it.
  const ownerRows =
    ownerScan && relatedIds.size > 1
      ? projectOwner(new Set([...(relatedIdsByRepo.get(repo.id) ?? []), ...equivalentIds]))
      : candidates
  const relatedRepoIds = new Set(relatedIdsByRepo.keys())
  relatedRepoIds.delete(repo.id)
  if (relatedRepoIds.size === 0) {
    const projected = projectResolvedWorktreeLineage(ownerRows, lineageById)
    return projected[ownerRows.findIndex((row) => row.id === target.id)] ?? null
  }
  const hostId = getRepoExecutionHostId(repo)
  const relatedRepos: Repo[] = []
  for (const relatedRepoId of relatedRepoIds) {
    const matching = repoOwners
      .rowsFor(relatedRepoId)
      .filter((candidate) => getRepoExecutionHostId(candidate) === hostId)
    if (matching.length > 1) {
      return null
    }
    if (matching.length === 1) {
      relatedRepos.push(matching[0])
    }
  }
  const projectRuntimeByRepoId = resolveLocalProjectRuntimesForRepos(store, relatedRepos)
  const otherRows = await Promise.all(
    relatedRepos.map(async (relatedRepo) => {
      const count = repoOwners.rowsFor(relatedRepo.id).length
      const scan = isFolderRepo(relatedRepo)
        ? null
        : await scanRepoWorktreeRows(deps, relatedRepo, projectRuntimeByRepoId, count)
      if (scan?.ok) {
        adoptUnicodeVariantWorktreeMeta(store, relatedRepo, scan.worktrees)
      }
      const kept = scanRowsWithIds(
        relatedRepo,
        scan,
        relatedIdsByRepo.get(relatedRepo.id) ?? new Set()
      )
      const owned = new Map<string, WorktreeMeta | undefined>()
      const stamped = stampRepoWorktreeRows(deps, relatedRepo, kept, metaById, count, owned, false)
      return projectRepoWorktreeRows(deps, relatedRepo, kept, metaById, count, stamped, owned)
    })
  )
  const projected = projectResolvedWorktreeLineage([...ownerRows, ...otherRows.flat()], lineageById)
  return projected[ownerRows.findIndex((row) => row.id === target.id)] ?? null
}

type ScanRowIndex = {
  /** Scan positions by composed worktree id. */
  byId: Map<string, number[]>
  /** Composed worktree ids by identity key, in scan order. */
  byIdentity: Map<string, string[]>
  /** Scan positions by normalized comparison path, built lazily on first path lookup. */
  byPath: Map<string, number[]> | null
}

// Observed scans are never mutated, so each is keyed once and later lookups read only their own rows.
const scanRowIndexes = new WeakMap<readonly GitWorktreeInfo[], Map<string, ScanRowIndex>>()

function scanRowIndex(repo: Repo, worktrees: readonly GitWorktreeInfo[]): ScanRowIndex {
  let byRepo = scanRowIndexes.get(worktrees)
  if (!byRepo) {
    byRepo = new Map()
    scanRowIndexes.set(worktrees, byRepo)
  }
  let index = byRepo.get(repo.id)
  if (!index) {
    index = { byId: new Map(), byIdentity: new Map(), byPath: null }
    for (const [position, git] of worktrees.entries()) {
      const id = composeWorktreeId(repo.id, git.path)
      const positions = index.byId.get(id)
      if (positions) {
        positions.push(position)
        continue
      }
      index.byId.set(id, [position])
      const key = worktreeIdentityKey(id)
      const spellings = index.byIdentity.get(key)
      if (spellings) {
        spellings.push(id)
      } else {
        index.byIdentity.set(key, [id])
      }
    }
    byRepo.set(repo.id, index)
  }
  return index
}

/** Matching checkouts for one normalized worktree identity key, in scan order. */
export function scanRowsForIdentity(
  repo: Repo,
  worktrees: readonly GitWorktreeInfo[],
  identityKey: string
): GitWorktreeInfo[] {
  const { byId, byIdentity } = scanRowIndex(repo, worktrees)
  const ids = byIdentity.get(identityKey)
  if (!ids) {
    return []
  }
  const positions = ids.flatMap((id) => byId.get(id) ?? []).sort((a, b) => a - b)
  return positions.map((position) => worktrees[position])
}

/** Matching checkouts for one normalized comparison path, in scan order. */
export function scanRowsForPath(
  repo: Repo,
  worktrees: readonly GitWorktreeInfo[],
  pathKey: string
): GitWorktreeInfo[] {
  const index = scanRowIndex(repo, worktrees)
  if (!index.byPath) {
    const byPath = new Map<string, number[]>()
    for (const [position, git] of worktrees.entries()) {
      const key = normalizeRuntimePathForComparison(git.path)
      const positions = byPath.get(key)
      if (positions) {
        positions.push(position)
      } else {
        byPath.set(key, [position])
      }
    }
    index.byPath = byPath
  }
  const positions = index.byPath.get(pathKey)
  return positions ? positions.map((position) => worktrees[position]) : []
}

/** The scan limited to the Git checkouts with these ids, in scan order; a folder repo has no scan to narrow. */
function scanRowsWithIds(
  repo: Repo,
  scan: RepoWorktreeRowsScan | null,
  ids: ReadonlySet<string>
): RepoWorktreeRowsScan | null {
  if (!scan) {
    return null
  }
  const { byId } = scanRowIndex(repo, scan.worktrees)
  const positions = [...ids].flatMap((id) => byId.get(id) ?? []).sort((a, b) => a - b)
  return { ...scan, worktrees: positions.map((position) => scan.worktrees[position]) }
}

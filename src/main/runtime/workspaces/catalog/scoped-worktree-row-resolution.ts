import {
  splitWorktreeIdForFilesystem,
  composeWorktreeId,
  worktreeIdentityKey
} from '../../../../shared/worktree/id'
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
import { observationForRuntimeResult } from './runtime-worktree-catalog-read'
import { getLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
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
}

/** Owner repos already scanned and stamped by one batch of id lookups, so each repo's rows are read
 *  once per batch instead of once per id. Lives only as long as its batch. */
export type ScopedWorktreeReads = Map<string, Promise<OwnerRead>>

export type ScopedRemovalLineage = (read: () => Promise<RepoWorktreeRow | null>) => void

export function createScopedWorktreeReads(): ScopedWorktreeReads {
  return new Map()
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
  // Stamp the whole scan as a full join would; only the projection below is narrowed.
  const metaById = store.getAllWorktreeMeta() ?? {}
  return { scan, metaById, stamped: stampRepoWorktreeRows(deps, repo, scan, metaById, ownerCount) }
}

export type ScopedWorktreeOwner = { repo: Repo; ownerCount: number }

export type ScopedWorktreeIdArgs = [
  worktreeId: string,
  requiredHostId?: ExecutionHostId,
  reads?: ScopedWorktreeReads,
  deferRemovalLineage?: ScopedRemovalLineage,
  removalOwner?: ScopedWorktreeOwner
]

/** Resolve one id through its host owner and lineage repos; ambiguous ownership returns null for fleet fallback. */
export async function resolveScopedWorktreeIdRow(
  deps: RepoWorktreeRowDeps,
  ...[worktreeId, requiredHostId, reads, deferRemovalLineage, removalOwner]: ScopedWorktreeIdArgs
): Promise<RepoWorktreeRow | null> {
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  if (!parsed?.repoId || !parsed.worktreePath) {
    return null
  }
  const selected =
    removalOwner ??
    findScopedOwner(deps, parsed.repoId, requiredHostId, Boolean(deferRemovalLineage))
  if (!selected) {
    return null
  }
  const { repo, ownerCount } = selected
  const readKey = `${getRepoExecutionHostId(repo)}\0${repo.id}`
  const scanGeneration = getLocalWorktreeScanGeneration(repo.id)
  let ownerRead = reads?.get(readKey)
  if (!ownerRead) {
    ownerRead = readOwner(deps, repo, ownerCount)
    reads?.set(readKey, ownerRead)
  }
  const observation = await ownerRead
  // Accept one normalized equivalent id; multiple path matches remain ambiguous (#16243).
  const comparisonKey = worktreeIdentityKey(worktreeId)
  const equivalentIds = new Set(
    observation.scan
      ? (scanRowIndex(repo, observation.scan.worktrees).byIdentity.get(comparisonKey) ?? [])
      : []
  )
  const candidates = projectOwnerRows(deps, repo, observation, ownerCount, equivalentIds)
  const exact = candidates.find((worktree) => worktree.id === worktreeId)
  const equivalent = candidates.filter(
    (worktree) => worktreeIdentityKey(worktree.id) === comparisonKey
  )
  // A removal miss may fall back to stale metadata. Ambiguity must never take that path.
  if ((removalOwner || deferRemovalLineage) && !exact && equivalent.length > 1) {
    throw new Error('selector_ambiguous')
  }
  const target = exact ?? (equivalent.length === 1 ? equivalent[0] : null)
  if (!target) {
    return null
  }
  if (deferRemovalLineage) {
    // Keep the matched ID and repo. Only the inventory used to project lineage may need refreshing.
    const listing = deps.getCachedSuccessfulScan?.(repo)
    const observed = listing && observationForRuntimeResult(listing)
    deferRemovalLineage(async () => {
      const currentListing = deps.getCachedSuccessfulScan?.(repo)
      const current = currentListing && observationForRuntimeResult(currentListing)
      const fresh =
        scanGeneration === getLocalWorktreeScanGeneration(repo.id) && observed === current
          ? observation
          : await readOwner(deps, repo, ownerCount)
      const ids = new Set([target.id])
      const rows = projectOwnerRows(deps, repo, fresh, ownerCount, ids)
      return projectScopedLineage(deps, repo, fresh, ownerCount, ids, rows, target.id)
    })
    return target
  }
  return projectScopedLineage(
    deps,
    repo,
    observation,
    ownerCount,
    equivalentIds,
    candidates,
    target.id
  )
}

function findScopedOwner(
  { store }: RepoWorktreeRowDeps,
  repoId: string,
  hostId?: ExecutionHostId,
  refuseAmbiguous = false
): ScopedWorktreeOwner | null {
  const owners = createRepoRowExecutionHostLookup(store.getRepos()).rowsFor(repoId)
  const matches = owners.filter(
    (repo) => hostId === undefined || getRepoExecutionHostId(repo) === hostId
  )
  if (refuseAmbiguous && matches.length > 1) {
    throw new Error('selector_ambiguous')
  }
  return matches.length === 1 ? { repo: matches[0], ownerCount: owners.length } : null
}

function projectOwnerRows(
  deps: RepoWorktreeRowDeps,
  repo: Repo,
  observation: OwnerRead,
  ownerCount: number,
  ids: ReadonlySet<string>
): RepoWorktreeRow[] {
  return projectRepoWorktreeRows(
    deps,
    repo,
    scanRowsWithIds(repo, observation.scan, ids),
    observation.metaById,
    ownerCount,
    observation.stamped
  )
}

async function projectScopedLineage(
  deps: RepoWorktreeRowDeps,
  repo: Repo,
  observation: OwnerRead,
  ownerCount: number,
  candidateIds: ReadonlySet<string>,
  candidates: RepoWorktreeRow[],
  targetId: string
): Promise<RepoWorktreeRow | null> {
  const { store } = deps
  const lineageById = store.getAllWorktreeLineage?.() ?? {}
  const relatedIds = getConnectedWorktreeLineageIds([targetId], lineageById)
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
    observation.scan && relatedIds.size > 1
      ? projectOwnerRows(
          deps,
          repo,
          observation,
          ownerCount,
          new Set([...(relatedIdsByRepo.get(repo.id) ?? []), ...candidateIds])
        )
      : candidates
  const relatedRepoIds = new Set(relatedIdsByRepo.keys())
  relatedRepoIds.delete(repo.id)
  const hostId = getRepoExecutionHostId(repo)
  const registered = store.getRepos()
  const relatedOwners = createRepoRowExecutionHostLookup(registered)
  const relatedRepos = registered.filter(
    (candidate) => relatedRepoIds.has(candidate.id) && getRepoExecutionHostId(candidate) === hostId
  )
  if (new Set(relatedRepos.map((candidate) => candidate.id)).size !== relatedRepos.length) {
    return null
  }
  const projectRuntimeByRepoId = resolveLocalProjectRuntimesForRepos(store, relatedRepos)
  const otherRows = await Promise.all(
    relatedRepos.map(async (relatedRepo) => {
      const count = relatedOwners.rowsFor(relatedRepo.id).length
      const scan = isFolderRepo(relatedRepo)
        ? null
        : await scanRepoWorktreeRows(deps, relatedRepo, projectRuntimeByRepoId, count)
      const stamped = stampRepoWorktreeRows(deps, relatedRepo, scan, observation.metaById, count)
      const kept = scanRowsWithIds(
        relatedRepo,
        scan,
        relatedIdsByRepo.get(relatedRepo.id) ?? new Set()
      )
      return projectRepoWorktreeRows(deps, relatedRepo, kept, observation.metaById, count, stamped)
    })
  )
  const projected = projectResolvedWorktreeLineage([...ownerRows, ...otherRows.flat()], lineageById)
  return projected[ownerRows.findIndex((row) => row.id === targetId)] ?? null
}

type ScanRowIndex = {
  /** Scan positions by composed worktree id. */
  byId: Map<string, number[]>
  /** Composed worktree ids by identity key, in scan order. */
  byIdentity: Map<string, string[]>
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
    index = { byId: new Map(), byIdentity: new Map() }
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

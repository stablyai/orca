import { splitWorktreeIdForFilesystem, worktreeIdentityKey } from '../../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { scanRowIndex, scanRowsWithIds } from './scoped-worktree-scan-index'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  getConnectedWorktreeLineageIds,
  projectResolvedWorktreeLineage
} from '../../../../shared/worktree/lineage/resolved-worktree-lineage'
import { observationForRuntimeResult } from './runtime-worktree-catalog-read'
import { getLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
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
  if (scan?.ok) {
    adoptUnicodeVariantWorktreeMeta(store, repo, scan.worktrees)
  }
  const metaById = store.getAllWorktreeMeta() ?? {}
  return { scan, metaById, stamped: new Map(), ownedMeta: new Map() }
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
  if ((removalOwner || deferRemovalLineage) && observation.scan?.ok && equivalentIds.size > 0) {
    const matched = scanRowsWithIds(repo, observation.scan, equivalentIds)
    if (
      matched &&
      adoptUnicodeVariantWorktreeMeta(deps.store, repo, matched.worktrees, { oneTarget: true })
    ) {
      observation.metaById = deps.store.getAllWorktreeMeta() ?? {}
    }
  }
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
  const { scan, metaById, stamped, ownedMeta } = observation
  const missing = new Set([...ids].filter((id) => !stamped.has(id) && !ownedMeta.has(id)))
  if (scan && missing.size > 0) {
    const sub = scanRowsWithIds(repo, scan, missing)
    for (const [id, meta] of stampRepoWorktreeRows(
      deps,
      repo,
      sub,
      metaById,
      ownerCount,
      ownedMeta,
      false
    )) {
      stamped.set(id, meta)
    }
  }
  const kept = scanRowsWithIds(repo, scan, ids)
  return projectRepoWorktreeRows(deps, repo, kept, metaById, ownerCount, stamped, ownedMeta)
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
      if (scan?.ok) {
        adoptUnicodeVariantWorktreeMeta(store, relatedRepo, scan.worktrees)
      }
      const kept = scanRowsWithIds(
        relatedRepo,
        scan,
        relatedIdsByRepo.get(relatedRepo.id) ?? new Set()
      )
      const { metaById } = observation
      const owned = new Map<string, WorktreeMeta | undefined>()
      const stamped = stampRepoWorktreeRows(deps, relatedRepo, kept, metaById, count, owned, false)
      return projectRepoWorktreeRows(deps, relatedRepo, kept, metaById, count, stamped, owned)
    })
  )
  const projected = projectResolvedWorktreeLineage([...ownerRows, ...otherRows.flat()], lineageById)
  return projected[ownerRows.findIndex((row) => row.id === targetId)] ?? null
}

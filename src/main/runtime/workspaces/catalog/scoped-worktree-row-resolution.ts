import { splitWorktreeIdForFilesystem, worktreeIdentityKey } from '../../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  buildWorktreeLineageChildrenIndex,
  getConnectedWorktreeLineageIds,
  projectResolvedWorktreeLineage,
  type WorktreeLineageChildrenIndex
} from '../../../../shared/worktree/lineage/resolved-worktree-lineage'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import {
  createLocalProjectRuntimeLookup,
  type LocalProjectRuntimeLookup
} from '../../../workspaces/execution-host/local-project-runtime-lookup'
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
import {
  scanRowIndex,
  scanRowsForIdentity,
  scanRowsForPath,
  scanRowsWithIds
} from './scoped-worktree-scan-index'

export { scanRowsForIdentity, scanRowsForPath }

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
type ScopedLineageSnapshot = {
  lineageById: Readonly<Record<string, WorktreeLineage>>
  childrenByParentId: WorktreeLineageChildrenIndex
}
type ScopedBatchState = {
  repoOwners?: ScopedRepoOwners
  projectRuntimes?: LocalProjectRuntimeLookup
  lineage?: ScopedLineageSnapshot
}

const scopedBatchStateByReads = new WeakMap<ScopedWorktreeReads, ScopedBatchState>()

function batchStateFor(reads: ScopedWorktreeReads): ScopedBatchState {
  let state = scopedBatchStateByReads.get(reads)
  if (!state) {
    state = {}
    scopedBatchStateByReads.set(reads, state)
  }
  return state
}

export function peekScopedRepoOwners(
  reads: ScopedWorktreeReads | undefined
): ScopedRepoOwners | undefined {
  return reads ? scopedBatchStateByReads.get(reads)?.repoOwners : undefined
}

export function readScopedRepoOwners(
  store: Pick<RepoWorktreeRowDeps['store'], 'getRepos'>,
  reads?: ScopedWorktreeReads
): ScopedRepoOwners {
  if (!reads) {
    return createRepoRowExecutionHostLookup(store.getRepos())
  }
  const state = batchStateFor(reads)
  state.repoOwners ??= createRepoRowExecutionHostLookup(store.getRepos())
  return state.repoOwners
}

function readScopedProjectRuntimes(
  store: RepoWorktreeRowDeps['store'],
  repos: readonly Repo[],
  reads?: ScopedWorktreeReads
) {
  if (!reads) {
    return resolveLocalProjectRuntimesForRepos(store, repos)
  }
  const state = batchStateFor(reads)
  state.projectRuntimes ??= createLocalProjectRuntimeLookup(store)
  return state.projectRuntimes.resolveForRepos(repos)
}

function readScopedLineage(
  store: RepoWorktreeRowDeps['store'],
  reads?: ScopedWorktreeReads
): ScopedLineageSnapshot {
  if (!reads) {
    const lineageById = store.getAllWorktreeLineage?.() ?? {}
    return { lineageById, childrenByParentId: buildWorktreeLineageChildrenIndex(lineageById) }
  }
  const state = batchStateFor(reads)
  if (!state.lineage) {
    const lineageById = store.getAllWorktreeLineage?.() ?? {}
    state.lineage = {
      lineageById,
      childrenByParentId: buildWorktreeLineageChildrenIndex(lineageById)
    }
  }
  return state.lineage
}

async function readOwner(
  deps: RepoWorktreeRowDeps,
  repo: Repo,
  ownerCount: number,
  reads?: ScopedWorktreeReads
): Promise<OwnerRead> {
  const { store } = deps
  const scan = isFolderRepo(repo)
    ? null
    : await scanRepoWorktreeRows(
        deps,
        repo,
        readScopedProjectRuntimes(store, [repo], reads),
        ownerCount
      )
  if (scan?.ok) {
    adoptUnicodeVariantWorktreeMeta(store, repo, scan.worktrees)
  }
  const metaById = store.getAllWorktreeMeta() ?? {}
  return { scan, metaById, stamped: new Map(), ownedMeta: new Map() }
}

function getOrReadOwner(
  deps: RepoWorktreeRowDeps,
  repo: Repo,
  ownerCount: number,
  reads?: ScopedWorktreeReads
): Promise<OwnerRead> {
  const readKey = `${getRepoExecutionHostId(repo)}\0${repo.id}`
  let ownerRead = reads?.get(readKey)
  if (!ownerRead) {
    ownerRead = readOwner(deps, repo, ownerCount, reads)
    reads?.set(readKey, ownerRead)
  }
  return ownerRead
}

function projectOwnerRows(
  deps: RepoWorktreeRowDeps,
  repo: Repo,
  ownerCount: number,
  owner: OwnerRead,
  ids: ReadonlySet<string>
): RepoWorktreeRow[] {
  const { scan, metaById, stamped, ownedMeta } = owner
  const missing = new Set([...ids].filter((id) => !stamped.has(id) && !ownedMeta.has(id)))
  if (scan && missing.size > 0) {
    const sub = scanRowsWithIds(repo, scan, missing)
    for (const [id, m] of stampRepoWorktreeRows(
      deps,
      repo,
      sub,
      metaById,
      ownerCount,
      ownedMeta,
      false
    )) {
      stamped.set(id, m)
    }
  }
  const kept = scanRowsWithIds(repo, scan, ids)
  return projectRepoWorktreeRows(deps, repo, kept, metaById, ownerCount, stamped, ownedMeta)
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
  const owner = await getOrReadOwner(deps, repo, ownerCount, reads)
  const { scan: ownerScan } = owner
  // Accept one normalized equivalent id; multiple path matches remain ambiguous (#16243).
  const comparisonKey = worktreeIdentityKey(worktreeId)
  const equivalentIds = new Set(
    ownerScan ? (scanRowIndex(repo, ownerScan.worktrees).byIdentity.get(comparisonKey) ?? []) : []
  )
  const candidates = projectOwnerRows(deps, repo, ownerCount, owner, equivalentIds)
  const exact = candidates.find((worktree) => worktree.id === worktreeId)
  const equivalent = candidates.filter(
    (worktree) => worktreeIdentityKey(worktree.id) === comparisonKey
  )
  const target = exact ?? (equivalent.length === 1 ? equivalent[0] : null)
  if (!target) {
    return null
  }
  const { lineageById, childrenByParentId } = readScopedLineage(store, reads)
  const relatedIds = getConnectedWorktreeLineageIds([target.id], lineageById, childrenByParentId)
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
      ? projectOwnerRows(
          deps,
          repo,
          ownerCount,
          owner,
          new Set([...(relatedIdsByRepo.get(repo.id) ?? []), ...equivalentIds])
        )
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
  // Share one temporary batch across related repos when unbatched so projects are walked once.
  const relatedReads = reads ?? createScopedWorktreeReads()
  const otherRows = await Promise.all(
    relatedRepos.map(async (relatedRepo) => {
      const count = repoOwners.rowsFor(relatedRepo.id).length
      const relatedOwner = await getOrReadOwner(deps, relatedRepo, count, relatedReads)
      return projectOwnerRows(
        deps,
        relatedRepo,
        count,
        relatedOwner,
        relatedIdsByRepo.get(relatedRepo.id) ?? new Set()
      )
    })
  )
  const projected = projectResolvedWorktreeLineage([...ownerRows, ...otherRows.flat()], lineageById)
  return projected[ownerRows.findIndex((row) => row.id === target.id)] ?? null
}

/** The repo plus each repo on its host that its worktree lineage reaches, so a scan of these
 *  projects that repo's lineage as the fleet scan would. */
export function lineageConnectedRepos(
  store: Pick<RuntimeStore, 'getRepos' | 'getAllWorktreeLineage'>,
  repo: Repo
): Repo[] {
  const lineageById = store.getAllWorktreeLineage?.() ?? {}
  const repoIdOf = (id: string): string | undefined => splitWorktreeIdForFilesystem(id)?.repoId
  const seeds = Object.entries(lineageById)
    .flatMap(([childId, lineage]) => [childId, lineage.parentWorktreeId])
    .filter((id) => repoIdOf(id) === repo.id)
  const related = getConnectedWorktreeLineageIds(seeds, lineageById)
  const relatedRepoIds = new Set([...related].map(repoIdOf))
  relatedRepoIds.delete(repo.id)
  const hostId = getRepoExecutionHostId(repo)
  const isRelated = (candidate: Repo): boolean =>
    relatedRepoIds.has(candidate.id) && getRepoExecutionHostId(candidate) === hostId
  return [repo, ...store.getRepos().filter(isRelated)]
}

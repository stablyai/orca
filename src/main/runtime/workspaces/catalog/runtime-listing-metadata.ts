import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { WorkspaceMetadataCursor } from '../../../../shared/worktree/metadata/workspace-metadata-set'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WitnessedRuntimeWorktreeScan } from './runtime-witnessed-worktree-scan'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import {
  readAllWorktreeMetaForRepo,
  readWorktreeMetaForHost
} from '../../../persistence/host-qualified-worktree-meta'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId, repoCatalogCoversWorktree } from '../../../../shared/worktree/id'
import { collectPersistedWorktreeIdsForSessionHydration } from '../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'

export function readRuntimeWorktreeMetadata(
  store: RuntimeStore,
  repo: Repo,
  worktreeId: string,
  repoOwnerCount?: number
): WorktreeMeta | undefined {
  return (
    readWorktreeMetaForHost(store, worktreeId, getRepoExecutionHostId(repo)) ??
    getRepoOwnedWorktreeMeta(
      repo,
      worktreeId,
      store.getAllWorktreeMeta(),
      repoOwnerCount ?? store.getRepos().filter((row) => row.id === repo.id).length
    )
  )
}

/**
 * The metadata a listing reads, with the store's workspaceMetadata cursor taken in the same turn, so
 * clients can tell which published metadata records the listing includes.
 */
export function readRuntimeListingMetadata(
  store: RuntimeStore,
  repo: Repo,
  // An authoritative scan first re-keys metadata saved under another Unicode spelling of its paths.
  scan?: WitnessedRuntimeWorktreeScan
): {
  repoOwnerCount: number
  workspaceMetadata: WorkspaceMetadataCursor | undefined
  // The repo-owned metadata row for a worktree id, from this same read.
  ownedMeta: (worktreeId: string) => WorktreeMeta | undefined
} {
  // Recheck authority: the scan's metadata prune may have awaited since `superseded` was fixed.
  if (scan?.ok && !scan.superseded && scan.authorityCurrent()) {
    adoptUnicodeVariantWorktreeMeta(store, repo, scan.worktrees)
  }
  const workspaceMetadata = store.getWorkspaceMetadataCursor?.()
  const metaById = store.getAllWorktreeMeta()
  const repoOwnerCount = store.getRepos().filter((candidate) => candidate.id === repo.id).length
  return {
    repoOwnerCount,
    workspaceMetadata,
    ownedMeta: (worktreeId) => getRepoOwnedWorktreeMeta(repo, worktreeId, metaById, repoOwnerCount)
  }
}

export function hasPersistedWorkspaceOutsideFolderCatalog(
  store: RuntimeStore,
  repo: Repo
): boolean {
  const outsideCatalog = (id: string) =>
    getRepoIdFromWorktreeId(id) === repo.id && !repoCatalogCoversWorktree(repo, id)
  if (Object.keys(readAllWorktreeMetaForRepo(store, repo)).some(outsideCatalog)) {
    return true
  }
  const session = store.getWorkspaceSession?.(getRepoExecutionHostId(repo))
  if (session) {
    for (const key of collectPersistedWorktreeIdsForSessionHydration(session)) {
      if (outsideCatalog(normalizeWorkspaceSessionKeyToWorkspaceId(key))) {
        return true
      }
    }
  }
  return false
}

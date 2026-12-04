import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { DetectedWorktree, GitWorktreeInfo } from '../../../../shared/worktree/types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { getProjectHostSetupWorktreeMeta } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import { hasStrongOrcaMetadata } from '../../../../shared/worktree/visibility/ownership'
import type { Store } from '../../../persistence/loading-store/store'
import { readWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { WORKTREE_METADATA_DOMAINS } from '../../../persistence/profile-save-domains'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import {
  isWorktreeCatalogHostAvailable,
  requestDetectedGitWorktreesFromWorker
} from '../../../workspaces/catalog/worker/worktree-catalog-host-transport'
import {
  computeWorktreeListingMetaFlags,
  META_FLAG_STRONG_ORCA,
  toDetectedListingRepoSnapshot
} from '../../../workspaces/catalog/worker/worktree-catalog-worker-protocol'
import { mergeWorktree } from '../metadata/worktree-metadata-merge'
import { resolveWorktreeMetaWithDiscoveryBackfill } from './worktree-discovery-metadata'

const META_DOMAINS: readonly string[] = WORKTREE_METADATA_DOMAINS

function countRepoOwners(store: Store, repoId: string): number {
  return (
    store.getRepoRegistrations?.(repoId).length ??
    store.getRepos().filter((candidate) => candidate.id === repoId).length
  )
}

function createOwnedMetaReader(store: Store, repo: Repo, ownerCount: number) {
  let allMeta: Record<string, WorktreeMeta> | undefined
  let loaded = false
  const ensureAllMeta = () => {
    if (!loaded) {
      allMeta = store.getAllWorktreeMeta?.()
      loaded = true
    }
    return allMeta
  }
  return {
    ensureAllMeta,
    read: (id: string): WorktreeMeta | undefined => {
      const direct = readWorktreeMetaForRepo(store, id, repo)
      if (direct !== undefined) {
        return direct
      }
      const snap = ensureAllMeta()
      const legacy = snap === undefined ? store.getWorktreeMeta?.(id) : undefined
      const map = snap ?? (legacy ? { [id]: legacy } : {})
      return getRepoOwnedWorktreeMeta(repo, id, map, ownerCount)
    }
  }
}

function needsDiscoveryBackfill(
  meta: WorktreeMeta | undefined,
  own: { projectId?: string; hostId?: Repo['executionHostId']; projectHostSetupId?: string }
): boolean {
  if (!meta?.instanceId) {
    return true
  }
  const same =
    meta.projectHostSetupId === undefined || meta.projectHostSetupId === own.projectHostSetupId
  return (
    (same && meta.projectId !== own.projectId) ||
    (same && meta.hostId === undefined && own.hostId !== undefined) ||
    (meta.projectHostSetupId === undefined && own.projectHostSetupId !== undefined)
  )
}

/** Offloads detected git worktree classification off Electron main while merging live metadata by revision. */
export async function buildDetectedGitWorktreesAsync(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  options: { isCurrent: () => boolean; fallback: () => DetectedWorktree[] }
): Promise<DetectedWorktree[] | null> {
  if (!options.isCurrent()) {
    return null
  }
  if (!isWorktreeCatalogHostAvailable() || gitWorktrees.length === 0) {
    return options.fallback()
  }
  if (gitWorktrees.length > 100) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (!options.isCurrent()) {
      return null
    }
  }
  const { worktreeVisibilityDefaults, workspaceDir, nestWorkspaces, workspaceDirHistory } =
    store.getSettings()
  adoptUnicodeVariantWorktreeMeta(store, repo, gitWorktrees)
  const preOwnerCount = countRepoOwners(store, repo.id)
  const preReader = createOwnedMetaReader(store, repo, preOwnerCount)
  const metaFlagsById: Record<string, number> = {}
  const preMetaById = new Map<string, WorktreeMeta>()
  const ids = gitWorktrees.map((w) => composeWorktreeId(repo.id, w.path))
  if (repo.folderUpgradeGitRootPath) {
    ids.push(composeWorktreeId(repo.id, repo.path))
  }
  for (const id of ids) {
    if (!(id in metaFlagsById)) {
      const meta = preReader.read(id)
      if (meta !== undefined) {
        preMetaById.set(id, meta)
        metaFlagsById[id] = computeWorktreeListingMetaFlags(meta)
      }
    }
  }

  let metaRev = 0
  let settingsRev = 0
  let repoRev = 0
  const hasRevision = typeof store.onStateWritten === 'function'
  const unsub = store.onStateWritten?.((domains) => {
    if (domains === undefined || domains.some((d) => META_DOMAINS.includes(d))) {
      metaRev += 1
    }
    if (domains === undefined || domains.includes('settings')) {
      settingsRev += 1
    }
    if (domains === undefined || domains.includes('repos') || domains.includes('projects')) {
      repoRev += 1
    }
  })

  try {
    const result = await requestDetectedGitWorktreesFromWorker({
      repo: toDetectedListingRepoSnapshot(repo),
      settings: { worktreeVisibilityDefaults, workspaceDir, nestWorkspaces, workspaceDirHistory },
      gitWorktrees,
      metaFlagsById,
      importedExternalWorktreePaths: repo.importedExternalWorktreePaths
    })
    if (!options.isCurrent()) {
      return null
    }
    const repoRevAfterAwait = repoRev
    const liveSettings = store.getSettings()
    const fallbackIfNeeded =
      settingsRev > 0 ||
      (!hasRevision &&
        (liveSettings.workspaceDir !== workspaceDir ||
          liveSettings.nestWorkspaces !== nestWorkspaces))
    const reread = !hasRevision || metaRev > 0
    if (fallbackIfNeeded || (result.collapsedDuplicates && reread)) {
      return options.fallback()
    }
    const liveOwnerCount = reread ? countRepoOwners(store, repo.id) : preOwnerCount
    const liveReader = reread ? createOwnedMetaReader(store, repo, liveOwnerCount) : preReader
    const hostSetup = getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
    const liveMetas = result.rows.map((row) =>
      reread ? liveReader.read(row.id) : preMetaById.get(row.id)
    )
    if (
      reread &&
      result.rows.some(
        (row, i) =>
          hasStrongOrcaMetadata(liveMetas[i]) !==
          (((metaFlagsById[row.id] ?? 0) & META_FLAG_STRONG_ORCA) !== 0)
      )
    ) {
      return options.fallback()
    }
    const detected: DetectedWorktree[] = []
    for (let i = 0; i < result.rows.length; i += 1) {
      const row = result.rows[i]
      let meta = liveMetas[i]
      if (row.visible && needsDiscoveryBackfill(meta, hostSetup)) {
        if ((!hasRevision || repoRev !== repoRevAfterAwait) && !options.isCurrent()) {
          return null
        }
        meta = resolveWorktreeMetaWithDiscoveryBackfill(
          store,
          repo,
          row.id,
          liveReader.ensureAllMeta(),
          liveOwnerCount
        )
      }
      detected.push({
        ...mergeWorktree(repo.id, row.gitWorktree, meta, repo.displayName, row),
        ownership: row.ownership,
        selectedCheckout: row.selectedCheckout,
        visible: row.visible,
        ...(row.visibilitySource ? { visibilitySource: row.visibilitySource } : {})
      })
    }
    if ((!hasRevision || repoRev !== repoRevAfterAwait) && !options.isCurrent()) {
      return null
    }
    return projectWorktreeLineageWithHostPeers(store, repo, detected)
  } catch (error) {
    if (!options.isCurrent()) {
      return null
    }
    console.warn(
      '[worktree-catalog] detected git listing host unavailable; falling back in-process:',
      error instanceof Error ? error.message : String(error)
    )
    return options.fallback()
  } finally {
    unsub?.()
  }
}

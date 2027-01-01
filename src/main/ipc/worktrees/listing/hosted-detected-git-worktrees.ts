import { isDeepStrictEqual } from 'node:util'
import type { Repo } from '#shared/repository/repo-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { DetectedWorktree, GitWorktreeInfo } from '#shared/worktree/types'
import { composeWorktreeId } from '#shared/worktree/id'
import { getProjectHostSetupWorktreeMeta } from '#shared/project/host-setup/project-host-setup-lookup'
import { hasStrongOrcaMetadata } from '#shared/worktree/visibility/ownership'
import { errorMessage } from '#shared/errors/error-message'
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
  META_FLAG_EXISTS,
  META_FLAG_STRONG_ORCA,
  toDetectedListingRepoSnapshot
} from '../../../workspaces/catalog/worker/worktree-catalog-worker-protocol'
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'
import { resolveWorktreeMetaWithDiscoveryBackfill } from './worktree-discovery-metadata'
import { countRepoOwners } from '../../../workspaces/catalog/worktree-host-ownership'

const META_DOMAINS: readonly string[] = WORKTREE_METADATA_DOMAINS

function createOwnedMetaReader(store: Store, repo: Repo, ownerCount: number) {
  let allMeta: Record<string, WorktreeMeta> | undefined
  const ensureAllMeta = () => (allMeta ??= store.getAllWorktreeMeta())
  return {
    ensureAllMeta,
    read: (id: string): WorktreeMeta | undefined => {
      const direct = readWorktreeMetaForRepo(store, id, repo)
      if (direct !== undefined) {
        return direct
      }
      return getRepoOwnedWorktreeMeta(repo, id, ensureAllMeta(), ownerCount)
    }
  }
}

function needsDiscoveryBackfill(
  meta: WorktreeMeta | undefined,
  own: { projectId?: string; hostId?: Repo['executionHostId']; projectHostSetupId?: string }
): boolean {
  const same =
    meta?.projectHostSetupId === undefined || meta.projectHostSetupId === own.projectHostSetupId
  return (
    !meta?.instanceId ||
    (same && meta.projectId !== own.projectId) ||
    (same && meta.hostId === undefined && own.hostId !== undefined) ||
    (meta.projectHostSetupId === undefined && own.projectHostSetupId !== undefined)
  )
}

/** What the worker is told about each worktree's saved metadata, and the metadata it was told from. */
function readListingMeta(store: Store, repo: Repo, gitWorktrees: readonly GitWorktreeInfo[]) {
  const ownerCount = countRepoOwners(store, repo.id)
  const reader = createOwnedMetaReader(store, repo, ownerCount)
  const flagsById: Record<string, number> = {}
  const metaById = new Map<string, WorktreeMeta>()
  const ids = new Set<string>()
  const paths = gitWorktrees.map((w) => w.path)
  if (repo.folderUpgradeGitRootPath) {
    paths.push(repo.path)
  }
  for (const path of paths) {
    const id = composeWorktreeId(repo.id, path)
    if (!ids.has(id)) {
      ids.add(id)
      const meta = reader.read(id)
      if (meta !== undefined) {
        metaById.set(id, meta)
        flagsById[id] = computeWorktreeListingMetaFlags(meta)
      }
    }
  }
  return { ownerCount, reader, flagsById, metaById, ids }
}

const hadFlag = (flagsById: Record<string, number>, id: string, flag: number): boolean =>
  ((flagsById[id] ?? 0) & flag) !== 0

/** Counts the saves that land while the worker runs; a store that cannot say counts nothing. */
function countStateWrites(store: Store) {
  const writes = { meta: 0, settings: 0, repos: 0 }
  const counted = typeof store.onStateWritten === 'function'
  const stop = store.onStateWritten?.((domains) => {
    if (domains === undefined || domains.some((d) => META_DOMAINS.includes(d))) {
      writes.meta += 1
    }
    if (domains === undefined || domains.includes('settings')) {
      writes.settings += 1
    }
    if (domains === undefined || domains.includes('repos') || domains.includes('projects')) {
      writes.repos += 1
    }
  })
  return { writes, counted, stop }
}

type ListingSettings = Pick<
  GlobalSettings,
  'worktreeVisibilityDefaults' | 'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'
>

function listingSettingsChanged(before: ListingSettings, live: ListingSettings): boolean {
  const valueChanged = (a: unknown, b: unknown) => a !== b && !isDeepStrictEqual(a, b)
  return (
    live.workspaceDir !== before.workspaceDir ||
    live.nestWorkspaces !== before.nestWorkspaces ||
    valueChanged(live.worktreeVisibilityDefaults, before.worktreeVisibilityDefaults) ||
    valueChanged(live.workspaceDirHistory, before.workspaceDirHistory)
  )
}

/** Null when metadata appeared or went since the worker was told which worktrees have any. */
function rereadListingMeta(
  ids: ReadonlySet<string>,
  flagsById: Record<string, number>,
  read: (id: string) => WorktreeMeta | undefined
): Map<string, WorktreeMeta | undefined> | null {
  const liveMetaById = new Map<string, WorktreeMeta | undefined>()
  for (const id of ids) {
    const liveMeta = read(id)
    if ((liveMeta !== undefined) !== hadFlag(flagsById, id, META_FLAG_EXISTS)) {
      return null
    }
    liveMetaById.set(id, liveMeta)
  }
  return liveMetaById
}

/** Offloads detected git worktree classification off Electron main while merging live metadata by revision. */
export async function buildDetectedGitWorktreesAsync(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  options: {
    isCurrent: () => boolean
    fallback: () => DetectedWorktree[]
    selectedCheckoutCanonicalPath?: string
  }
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
  const settings = { worktreeVisibilityDefaults, workspaceDir, nestWorkspaces, workspaceDirHistory }
  adoptUnicodeVariantWorktreeMeta(store, repo, gitWorktrees)
  const listing = readListingMeta(store, repo, gitWorktrees)
  const { writes, counted, stop } = countStateWrites(store)
  try {
    const result = await requestDetectedGitWorktreesFromWorker({
      repo: toDetectedListingRepoSnapshot(repo, options.selectedCheckoutCanonicalPath),
      settings,
      gitWorktrees,
      metaFlagsById: listing.flagsById,
      importedExternalWorktreePaths: repo.importedExternalWorktreePaths
    })
    if (!options.isCurrent()) {
      return null
    }
    const repoWritesAfterAwait = writes.repos
    const repoMayHaveChanged = (): boolean => !counted || writes.repos !== repoWritesAfterAwait
    const liveSettings = store.getSettings()
    if ((!counted || writes.settings > 0) && listingSettingsChanged(settings, liveSettings)) {
      return options.fallback()
    }
    const reread = !counted || writes.meta > 0
    const liveOwnerCount = reread ? countRepoOwners(store, repo.id) : listing.ownerCount
    const liveReader = reread ? createOwnedMetaReader(store, repo, liveOwnerCount) : listing.reader
    const rereadAll = result.collapsedDuplicates && reread
    const liveMetaById = rereadAll
      ? rereadListingMeta(listing.ids, listing.flagsById, liveReader.read)
      : listing.metaById
    if (!liveMetaById) {
      return options.fallback()
    }
    const hostSetup = getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
    const liveMetas = result.rows.map((row) =>
      reread && !rereadAll ? liveReader.read(row.id) : liveMetaById.get(row.id)
    )
    if (
      reread &&
      result.rows.some(
        (row, i) =>
          hasStrongOrcaMetadata(liveMetas[i]) !==
          hadFlag(listing.flagsById, row.id, META_FLAG_STRONG_ORCA)
      )
    ) {
      return options.fallback()
    }
    const detected: DetectedWorktree[] = []
    for (let i = 0; i < result.rows.length; i += 1) {
      const row = result.rows[i]
      let meta = liveMetas[i]
      if (row.visible && needsDiscoveryBackfill(meta, hostSetup)) {
        if (repoMayHaveChanged() && !options.isCurrent()) {
          return null
        }
        const all = liveReader.ensureAllMeta()
        meta = resolveWorktreeMetaWithDiscoveryBackfill(store, repo, row.id, all, liveOwnerCount)
      }
      detected.push({
        ...mergeWorktree(repo.id, row.gitWorktree, meta, repo.displayName, row),
        ownership: row.ownership,
        selectedCheckout: row.selectedCheckout,
        visible: row.visible,
        ...(row.visibilitySource ? { visibilitySource: row.visibilitySource } : {})
      })
    }
    if (repoMayHaveChanged() && !options.isCurrent()) {
      return null
    }
    return projectWorktreeLineageWithHostPeers(store, repo, detected)
  } catch (error) {
    if (!options.isCurrent()) {
      return null
    }
    console.warn(
      '[worktree-catalog] detected git listing host unavailable; falling back in-process:',
      errorMessage(error)
    )
    return options.fallback()
  } finally {
    stop?.()
  }
}

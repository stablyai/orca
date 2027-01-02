import { preserveFolderUpgradeWorktreePath } from '../../../workspaces/catalog/folder-upgrade-worktree-path'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { parseWorktreeId } from '../../../workspaces/paths/worktree-logic'
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'
import {
  composeWorktreeId,
  getRepoIdFromWorktreeId,
  getWorktreePathBasenameFromId
} from '#shared/worktree/id'
import type { Repo } from '#shared/repository/repo-types'
import type { GitWorktreeInfo, DetectedWorktree, Worktree } from '#shared/worktree/types'
import type { Store } from '../../../persistence/loading-store/store'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import {
  peekWorktreeMetaForRepo,
  readAllWorktreeMetaForRepo,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import {
  buildKnownOrcaWorkspaceLayouts,
  toDetectedWorktree
} from '#shared/worktree/visibility/ownership'
import { isLegacyRepoForExternalWorktreeVisibility } from '#shared/worktree/visibility/external-worktree-visibility'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { collapsePathEqualWorktreeRows } from '../../../workspaces/catalog/path-equal-worktree-rows'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '#shared/worktree/visibility/visibility-sources'
import { resolveConfiguredWorktreeBasePaths } from '#shared/worktree/paths/configured-worktree-base-path'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import { countRepoOwners } from '../../../workspaces/catalog/worktree-host-ownership'
import { loggedMalformedWorktreeMetaKeys, warnOnce } from './worktree-listing-diagnostics'
import {
  getProjectHostSetupMetaUpdates,
  resolveWorktreeMetaWithDiscoveryBackfill
} from './worktree-discovery-metadata'

type SshWorktreeMetaCandidate = {
  id: string
  path: string
  meta: WorktreeMeta
}

type SshWorktreeMetaIndex = Map<string, SshWorktreeMetaCandidate[]>

function addSshWorktreeMetaEntry(
  index: SshWorktreeMetaIndex,
  worktreeId: string,
  meta: WorktreeMeta
): void {
  let parsed: { repoId: string; worktreePath: string }
  try {
    parsed = parseWorktreeId(worktreeId)
  } catch (err) {
    warnOnce(
      loggedMalformedWorktreeMetaKeys,
      worktreeId,
      `[worktrees] ignoring malformed persisted worktree metadata key "${worktreeId}"`,
      err
    )
    return
  }
  let candidates = index.get(parsed.repoId)
  if (!candidates) {
    candidates = []
    index.set(parsed.repoId, candidates)
  }
  candidates.push({ id: worktreeId, path: parsed.worktreePath, meta })
}

export function createSshWorktreeMetaIndex(
  entries: [string, WorktreeMeta][]
): SshWorktreeMetaIndex {
  const index: SshWorktreeMetaIndex = new Map()
  for (let i = 0; i < entries.length; i += 1) {
    addSshWorktreeMetaEntry(index, entries[i][0], entries[i][1])
  }
  return index
}

function hasOwnKeys(record: Readonly<Record<string, unknown>>): boolean {
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return true
    }
  }
  return false
}

// Scope ID parsing to one repo; enumerating the store snapshot still costs a full pass.
export function createSshWorktreeMetaIndexForRepo(
  allMeta: Record<string, WorktreeMeta>,
  repoId: string
): SshWorktreeMetaIndex {
  const index: SshWorktreeMetaIndex = new Map()
  for (const worktreeId in allMeta) {
    if (Object.hasOwn(allMeta, worktreeId) && getRepoIdFromWorktreeId(worktreeId) === repoId) {
      addSshWorktreeMetaEntry(index, worktreeId, allMeta[worktreeId])
    }
  }
  return index
}

function synthesizeSshGitWorktree(repo: Repo, path: string, meta: WorktreeMeta): GitWorktreeInfo {
  return {
    path,
    head: '',
    branch: '',
    isBare: false,
    isMainWorktree: areWorktreePathsEqual(path, repo.path),
    ...(meta.sparseDirectories !== undefined ||
    meta.sparseBaseRef !== undefined ||
    meta.sparsePresetId !== undefined
      ? { isSparse: true }
      : {})
  }
}

export function listDisconnectedSshWorktrees(
  store: Store,
  repo: Repo,
  metaIndex: SshWorktreeMetaIndex
): Worktree[] {
  const byWorktreeId = new Map<string, Worktree>()
  const expectedHostId = getRepoExecutionHostId(repo)
  const repoOwnerCount = countRepoOwners(store, repo.id)
  for (const candidate of metaIndex.get(repo.id) ?? []) {
    // An archived row has no checkout to show while its host is unreachable.
    if (
      (candidate.meta.hostId && candidate.meta.hostId !== expectedHostId) ||
      (!candidate.meta.hostId && repoOwnerCount > 1) ||
      candidate.meta.archivedCheckout
    ) {
      continue
    }
    const ownershipUpdates = getProjectHostSetupMetaUpdates(store, repo, candidate.meta)
    const hasUpdates = hasOwnKeys(ownershipUpdates)
    const meta = hasUpdates ? { ...candidate.meta, ...ownershipUpdates } : candidate.meta
    if (hasUpdates) {
      store.setWorktreeMeta(
        hostWorktreeTarget({ id: candidate.id, hostId: expectedHostId }),
        ownershipUpdates
      )
    }
    // Remote Windows paths need separator-independent basenames; host basename or repo displayName mislabels rows.
    const worktree = mergeWorktree(
      repo.id,
      synthesizeSshGitWorktree(repo, candidate.path, meta),
      meta,
      getWorktreePathBasenameFromId(candidate.id) ?? undefined
    )
    byWorktreeId.delete(worktree.id)
    byWorktreeId.set(worktree.id, worktree)
  }
  return [...byWorktreeId.values()]
}

export function buildDetectedGitWorktrees(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  allMetaOverride?: Record<string, WorktreeMeta>,
  selectedCheckoutCanonicalPath?: string
): DetectedWorktree[] {
  return buildDetectedCatalogWorktrees(
    store,
    repo,
    preserveFolderUpgradeWorktreePath(repo, gitWorktrees),
    { allMeta: allMetaOverride, persist: true, selectedCheckoutCanonicalPath }
  )
}

/**
 * For rows the catalog owner already put on this project's own path, so building them reads no disk.
 * Only a listing that checked Git may `persist` what it discovers: path adoption and metadata backfill.
 */
export function buildDetectedCatalogWorktrees(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  options: {
    allMeta?: Record<string, WorktreeMeta>
    persist: boolean
    selectedCheckoutCanonicalPath?: string
  }
): DetectedWorktree[] {
  const allMetaOverride = options.allMeta
  const readMeta = options.persist ? readWorktreeMetaForRepo : peekWorktreeMetaForRepo
  const settings = store.getSettings()
  const knownOrcaLayouts = buildKnownOrcaWorkspaceLayouts(settings, repo)
  const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
  const adopted = options.persist && adoptUnicodeVariantWorktreeMeta(store, repo, gitWorktrees)
  // A caller's snapshot predates the re-key.
  const allMeta =
    adopted && allMetaOverride
      ? readAllWorktreeMetaForRepo(store, repo)
      : (allMetaOverride ?? store.getAllWorktreeMeta())
  const repoOwnerCount = countRepoOwners(store, repo.id)
  const readOwnedMeta = (worktreeId: string): WorktreeMeta | undefined => {
    const direct = readMeta(store, worktreeId, repo)
    if (direct !== undefined) {
      return direct
    }
    return getRepoOwnedWorktreeMeta(repo, worktreeId, allMeta, repoOwnerCount)
  }
  // Keep failed removals and active missing-folder rows; other prunable registrations stay hidden (#8389).
  const liveWorktrees = collapsePathEqualWorktreeRows(
    repo,
    gitWorktrees.filter(
      (gitWorktree) =>
        !gitWorktree.prunable || !!gitWorktree.removalError || !!gitWorktree.folderMissing
    ),
    (worktreeId) => readOwnedMeta(worktreeId) !== undefined
  )
  const visibilityPaths: string[] = [repo.path]
  for (let i = 0; i < liveWorktrees.length; i += 1) {
    visibilityPaths.push(liveWorktrees[i].path)
  }
  const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
    visibilityPaths,
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  const detected = liveWorktrees.map((gitWorktree) => {
    const worktreeId = composeWorktreeId(repo.id, gitWorktree.path)
    const meta = readOwnedMeta(worktreeId)
    const worktree = mergeWorktree(repo.id, gitWorktree, meta, repo.displayName)
    const detected = toDetectedWorktree({
      repo,
      worktree,
      meta,
      settings,
      knownOrcaLayouts,
      isLegacyRepoForVisibility,
      worktreeVisibilitySourceMatcher,
      selectedCheckoutCanonicalPath: options.selectedCheckoutCanonicalPath
    })
    if (!detected.visible || !options.persist) {
      return detected
    }

    const backfilledMeta = resolveWorktreeMetaWithDiscoveryBackfill(
      store,
      repo,
      worktreeId,
      allMeta,
      repoOwnerCount
    )
    // Unchanged backfill preserves object identity, letting pure builders reuse the classified row.
    if (backfilledMeta === meta) {
      return detected
    }
    return toDetectedWorktree({
      repo,
      worktree: mergeWorktree(repo.id, gitWorktree, backfilledMeta, repo.displayName),
      meta: backfilledMeta,
      settings,
      knownOrcaLayouts,
      isLegacyRepoForVisibility,
      worktreeVisibilitySourceMatcher,
      selectedCheckoutCanonicalPath: options.selectedCheckoutCanonicalPath
    })
  })
  return projectWorktreeLineageWithHostPeers(store, repo, detected)
}

import { createHash } from 'node:crypto'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree, DetectedWorktree } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { Store } from '../../../persistence/loading-store/store'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { getIndexedWorktreeMetaIdsForRepoPrefix } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'
import { isWslMoveRepoBlocked } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost,
  peekWorktreeMetaForRepo,
  readWorktreeMetaForHost,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import {
  toDetectedWorktree,
  applyMetadataFallbackVisibility
} from '../../../../shared/worktree/visibility/ownership'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import {
  getProjectHostSetupWorktreeMeta,
  getWorkspaceOwnershipUpdates
} from '../../../../shared/project/host-setup/project-host-setup-lookup'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import { readFolderWorkspaceListing } from '../../../workspaces/catalog/folder-workspace-listing'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'
import { hasConflictingStoredWorktreeOwner } from '../../../workspaces/catalog/worktree-host-ownership'
import {
  getFolderWorkspaceInstanceIdentity,
  getFolderWorkspaceRootId,
  mergeFolderWorkspace
} from '../../../workspaces/catalog/folder-workspace-model'
import {
  isFolderProjectRowForRepo,
  listPerforceCopyRowIds
} from '../../../../shared/worktree/perforce-copy-worktree'

// Repairs stay in memory for read-only listings, and during WSL moves to avoid mutating the source store.
function folderMetaWriter(
  store: Store,
  repo: Repo,
  persist: boolean
): (worktreeId: string, updates: Partial<WorktreeMeta>) => WorktreeMeta {
  if (persist && !isWslMoveRepoBlocked(repo)) {
    return (worktreeId, updates) =>
      store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), updates)
  }
  const readMeta = persist ? readWorktreeMetaForRepo : peekWorktreeMetaForRepo
  return (worktreeId, updates) => {
    const existing = readMeta(store, worktreeId, repo)
    // Without persistence, derive root identity so repeated listings cannot mint new instances.
    const instanceId =
      existing?.instanceId ??
      (worktreeId === getFolderWorkspaceRootId(repo)
        ? createHash('sha256').update(worktreeId).digest('hex').slice(0, 32)
        : getFolderWorkspaceInstanceIdentity(repo, worktreeId))
    return mergeWorktreeMetaForWrite(existing, { ...updates, instanceId })
  }
}

export function listFolderWorkspaces(store: Store, repo: Repo, persist = true): Worktree[] {
  const writeMeta = folderMetaWriter(store, repo, persist)
  const ownerCount = store.getRepoRegistrations?.(repo.id).length ?? 1
  const { ids, metadata } = readFolderWorkspaceListing(store, repo, ownerCount)
  ids.push(...listPerforceCopyRowIds(repo, metadata))
  const ownership = getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
  return ids
    .map((worktreeId) => {
      const existing = getRepoOwnedWorktreeMeta(repo, worktreeId, metadata, ownerCount)
      const ownershipUpdates = getWorkspaceOwnershipUpdates(ownership, existing)
      const meta =
        existing?.instanceId && Object.keys(ownershipUpdates).length === 0
          ? existing
          : writeMeta(worktreeId, {
              instanceId:
                existing?.instanceId ?? getFolderWorkspaceInstanceIdentity(repo, worktreeId),
              ...ownershipUpdates,
              ...(existing ? {} : { displayName: repo.displayName, lastActivityAt: Date.now() })
            })
      return mergeFolderWorkspace(repo, worktreeId, meta)
    })
    .sort((a, b) => {
      if (a.isMainWorktree) {
        return -1
      }
      if (b.isMainWorktree) {
        return 1
      }
      return (b.createdAt ?? b.lastActivityAt) - (a.createdAt ?? a.lastActivityAt)
    })
}

/** A folder project's stored rows, or null when another host's metadata claims one of them. */
export function listFolderRepoWorktrees(
  store: Store,
  repo: Repo,
  persist = true
): DetectedWorktree[] | null {
  const rootId = getFolderWorkspaceRootId(repo)
  const instancePrefix = `${rootId}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
  const allWorktreeMeta = store.getAllWorktreeMeta()
  // Raw keys, not the host's own rows: another host's claim is what this looks for.
  const folderWorkspaceIds = (
    getIndexedWorktreeMetaIdsForRepoPrefix(allWorktreeMeta, repo.id) ?? Object.keys(allWorktreeMeta)
  ).filter((id) => isFolderProjectRowForRepo(repo, id, allWorktreeMeta, rootId, instancePrefix))
  return hasConflictingStoredWorktreeOwner(store, repo, folderWorkspaceIds)
    ? null
    : projectWorktreeLineageWithHostPeers(
        store,
        repo,
        buildFolderDetectedWorktrees(store, repo, persist)
      )
}

export function buildFolderDetectedWorktrees(
  store: Store,
  repo: Repo,
  persist = true
): DetectedWorktree[] {
  const settings = store.getSettings()
  const worktrees = listFolderWorkspaces(store, repo, persist)
  const readMeta = persist ? readWorktreeMetaForRepo : peekWorktreeMetaForRepo
  const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...worktrees.map((worktree) => worktree.path)],
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  return worktrees.map((worktree) =>
    toDetectedWorktree({
      repo,
      worktree,
      meta: readMeta(store, worktree.id, repo),
      settings,
      knownOrcaLayouts: [],
      isLegacyRepoForVisibility: true,
      worktreeVisibilitySourceMatcher
    })
  )
}

export function buildDisconnectedDetectedWorktrees(
  store: Store,
  repo: Repo,
  worktrees: Worktree[],
  options: { hostMeta?: Record<string, WorktreeMeta> } = {}
): DetectedWorktree[] {
  const settings = store.getSettings()
  const hostId = getRepoExecutionHostId(repo)
  const hostMeta = options.hostMeta ?? readAllWorktreeMetaForHost(store, hostId)
  const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...worktrees.map((worktree) => worktree.path)],
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  const detected = worktrees.map((worktree) => {
    const meta = readWorktreeMetaForHost(store, worktree.id, hostId) ?? hostMeta[worktree.id]
    const detected = toDetectedWorktree({
      repo,
      worktree,
      meta,
      settings,
      knownOrcaLayouts: [],
      isLegacyRepoForVisibility: true,
      worktreeVisibilitySourceMatcher
    })
    return applyMetadataFallbackVisibility(detected)
  })
  return projectWorktreeLineageWithHostPeers(store, repo, detected)
}

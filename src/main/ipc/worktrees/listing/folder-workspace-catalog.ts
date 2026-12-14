import { createHash } from 'node:crypto'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Worktree, DetectedWorktree } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { Store } from '../../../persistence/loading-store/store'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { isWslMoveRepoBlocked } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost,
  readWorktreeMetaForHost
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
import { getProjectHostSetupMetaUpdates } from './worktree-discovery-metadata'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'
import { getIndexedFolderWorkspaceInstanceIds } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'
import {
  getFolderWorkspaceInstanceIdentity,
  getFolderWorkspaceRootId,
  mergeFolderWorkspace
} from '../folder-workspace-model'

// During WSL moves, project repairs stay in memory to avoid mutating the source store.
function folderMetaWriter(
  store: Store,
  repo: Repo
): (worktreeId: string, updates: Partial<WorktreeMeta>) => WorktreeMeta {
  if (!isWslMoveRepoBlocked(repo)) {
    return (worktreeId, updates) =>
      store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), updates)
  }
  return (worktreeId, updates) => {
    const existing = store.getWorktreeMeta(worktreeId)
    // Without persistence, derive root identity so repeated listings cannot mint new instances.
    const instanceId =
      existing?.instanceId ??
      (worktreeId === getFolderWorkspaceRootId(repo)
        ? createHash('sha256').update(worktreeId).digest('hex').slice(0, 32)
        : getFolderWorkspaceInstanceIdentity(repo, worktreeId))
    return mergeWorktreeMetaForWrite(existing, { ...updates, instanceId })
  }
}

export function listFolderWorkspaces(store: Store, repo: Repo): Worktree[] {
  const writeMeta = folderMetaWriter(store, repo)
  const rootId = getFolderWorkspaceRootId(repo)
  const hostId = getRepoExecutionHostId(repo)
  const allMeta = readAllWorktreeMetaForHost(store, hostId, repo.id)
  const folderRepo = isFolderRepo(repo)
  const multipleOwners = store.getRepos().filter((candidate) => candidate.id === repo.id).length > 1
  const ids: string[] = folderRepo ? [rootId] : []
  const indexed = getIndexedFolderWorkspaceInstanceIds(allMeta, rootId)
  if (indexed) {
    for (let i = 0; i < indexed.length; i += 1) {
      ids.push(indexed[i])
    }
  } else {
    const instancePrefix = `${rootId}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
    for (const worktreeId in allMeta) {
      if (worktreeId.startsWith(instancePrefix) && Object.hasOwn(allMeta, worktreeId)) {
        ids.push(worktreeId)
      }
    }
  }

  return ids
    .filter((id) => {
      if (id === rootId) {
        return true
      }
      const meta = allMeta[id]
      return (
        (folderRepo || Boolean(meta?.taskFolderRoot)) &&
        (!multipleOwners || meta?.hostId === hostId)
      )
    })
    .map((worktreeId) => {
      const existing = allMeta[worktreeId]
      const ownershipUpdates = getProjectHostSetupMetaUpdates(store, repo, existing)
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
      if (a.id === rootId) {
        return -1
      }
      if (b.id === rootId) {
        return 1
      }
      return (b.createdAt ?? b.lastActivityAt) - (a.createdAt ?? a.lastActivityAt)
    })
}

export function buildFolderDetectedWorktrees(store: Store, repo: Repo): DetectedWorktree[] {
  const settings = store.getSettings()
  const worktrees = listFolderWorkspaces(store, repo)
  if (worktrees.length === 0) {
    return []
  }
  const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...worktrees.map((worktree) => worktree.path)],
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  return worktrees.map((worktree) =>
    toDetectedWorktree({
      repo,
      worktree,
      meta: store.getWorktreeMeta(worktree.id),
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

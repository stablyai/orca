import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'
import {
  getProjectHostSetupWorktreeMeta,
  getWorkspaceOwnershipUpdates
} from '../../../../shared/project/host-setup/project-host-setup-lookup'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult,
  Worktree
} from '../../../../shared/worktree/types'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  getRuntimeFolderWorkspaceRootId,
  mergeRuntimeFolderWorkspace
} from './runtime-folder-workspace'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isWslMoveRepoBlocked } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import {
  hostWorktreeTargetForRepo,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import { readFolderWorkspaceListing } from '../../../workspaces/catalog/folder-workspace-listing'
import { getLocalWorktreeCatalogVersion } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources,
  type WorktreeVisibilitySourceMatcher
} from '../../../../shared/worktree/visibility/visibility-sources'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { readRuntimeListingMetadata } from './runtime-listing-metadata'

/** Callers hold a local removal route; an `ssh:` or `runtime:` host is refused before this. */
export async function isLocalRuntimeWorktreePathMissing(
  worktreePath: string,
  localWorktreeGitOptions: { wslDistro?: string } = {}
): Promise<boolean> {
  const access = getLocalWorktreePathAccess(localWorktreeGitOptions, worktreePath)
  return isWorktreePathMissing(worktreePath, access.statPath)
}

function getRuntimeFolderWorkspaceInstanceIdentity(repo: Repo, worktreeId: string): string {
  const prefix = `${getRuntimeFolderWorkspaceRootId(repo)}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
  return worktreeId.startsWith(prefix) ? worktreeId.slice(prefix.length) : randomUUID()
}

type FolderWorkspaceStore = Pick<
  RuntimeStore,
  | 'getAllWorktreeMeta'
  | 'getAllWorktreeMetaForHost'
  | 'getRepoRegistrations'
  | 'getRepos'
  | 'setWorktreeMeta'
>

function runtimeFolderWorkspaceRows(
  store: FolderWorkspaceStore,
  repo: Repo,
  repoOwnerCount: number,
  stamp: boolean
): Worktree[] {
  const expectedHostId = getRepoExecutionHostId(repo)
  const { ids, metadata: allMeta } = readFolderWorkspaceListing(store, repo, repoOwnerCount)
  const canWrite = stamp && !isWslMoveRepoBlocked(repo)
  const ownership = repo.linkedFolderProjectId
    ? getProjectHostSetupWorktreeMeta([], repo)
    : undefined
  return ids.map((worktreeId) => {
    const existing = getRepoOwnedWorktreeMeta(repo, worktreeId, allMeta, repoOwnerCount)
    const updates = ownership ? getWorkspaceOwnershipUpdates(ownership, existing) : undefined
    const repair = updates && Object.keys(updates).length > 0
    let meta: Partial<WorktreeMeta> = repair ? { ...existing, ...updates } : (existing ?? {})
    if (canWrite && (existing || repoOwnerCount === 1) && (!existing?.instanceId || repair)) {
      meta = store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
        ...updates,
        instanceId:
          existing?.instanceId ?? getRuntimeFolderWorkspaceInstanceIdentity(repo, worktreeId),
        ...(existing ? {} : { displayName: repo.displayName, lastActivityAt: Date.now() })
      })
    }
    return {
      ...mergeRuntimeFolderWorkspace(repo, worktreeId, meta),
      hostId: repoOwnerCount === 1 ? (meta.hostId ?? expectedHostId) : expectedHostId
    }
  })
}

export function listRuntimeFolderWorkspaces(
  store: FolderWorkspaceStore,
  repo: Repo,
  repoOwnerCount = store.getRepoRegistrations?.(repo.id).length ??
    store.getRepos().filter((candidate) => candidate.id === repo.id).length
): Worktree[] {
  return runtimeFolderWorkspaceRows(store, repo, repoOwnerCount, true)
}

export function listDetectedRuntimeFolderWorkspaces(
  store: RuntimeStore,
  repo: Repo,
  visibilityDefaults: Parameters<typeof resolveCustomWorktreeVisibilitySources>[1],
  acceptRepoCatalogKind: boolean,
  detect: (
    worktree: Worktree,
    matcher: WorktreeVisibilitySourceMatcher,
    meta: WorktreeMeta | null
  ) => DetectedWorktree
): DetectedWorktreeListResult {
  const worktrees = listRuntimeFolderWorkspaces(store, repo)
  const listed = readRuntimeListingMetadata(store, repo)
  const matcher = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...worktrees.map((worktree) => worktree.path)],
    resolveCustomWorktreeVisibilitySources(repo, visibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  const detected = worktrees.map((worktree) =>
    detect(
      worktree,
      matcher,
      (listed.repoOwnerCount > 1
        ? readWorktreeMetaForRepo(store, worktree.id, repo)
        : listed.ownedMeta(worktree.id)) ?? null
    )
  )
  return {
    repoId: repo.id,
    repoKind: 'folder',
    // Older clients treat every omitted checkout as deleted.
    authoritative: acceptRepoCatalogKind || repo.hadGitWorktreeCatalog !== true,
    source: 'git',
    catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
    workspaceMetadata: listed.workspaceMetadata,
    worktrees: projectWorktreeLineageWithHostPeers(store, repo, detected)
  }
}

export function projectRuntimeFolderWorkspaces(
  store: FolderWorkspaceStore,
  repo: Repo,
  repoOwnerCount: number
): Worktree[] {
  return runtimeFolderWorkspaceRows(store, repo, repoOwnerCount, false)
}

export async function runtimePathExists(pathValue: string): Promise<boolean> {
  try {
    await stat(pathValue)
    return true
  } catch (error) {
    if (isENOENT(error)) {
      return false
    }
    throw error
  }
}

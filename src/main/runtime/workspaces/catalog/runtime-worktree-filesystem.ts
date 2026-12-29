import { stat } from 'node:fs/promises'
import { getProjectHostSetupWorktreeMeta } from '#shared/project/host-setup/project-host-setup-lookup'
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
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { getFolderWorkspaceInstanceIdentity } from '../../../workspaces/catalog/folder-workspace-model'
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
  const canWrite = stamp && !isWslMoveRepoBlocked(repo)
  // Repo-backed setups derive their identity from the registration. Avoid scanning the
  // entire setup catalog once per repo when projecting a fleet snapshot.
  const ownership = getProjectHostSetupWorktreeMeta([], repo)
  return readFolderWorkspaceListing(
    store,
    repo,
    repoOwnerCount,
    ownership,
    (worktreeId, existing, updates) => {
      const repair = Object.keys(updates).length > 0
      // Project missing ownership on ordinary folders without turning a read into a new write.
      const needsStamp = !existing?.instanceId || (repo.linkedFolderProjectId && repair)
      let meta: Partial<WorktreeMeta> = repair ? { ...existing, ...updates } : (existing ?? {})
      if (canWrite && (existing || repoOwnerCount === 1) && needsStamp) {
        meta = store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
          ...updates,
          instanceId: existing?.instanceId ?? getFolderWorkspaceInstanceIdentity(repo, worktreeId),
          ...(existing ? {} : { displayName: repo.displayName, lastActivityAt: Date.now() })
        })
      }
      const hostId = repoOwnerCount === 1 ? (meta.hostId ?? expectedHostId) : expectedHostId
      return meta.hostId === hostId ? meta : { ...meta, hostId }
    }
  )
}

export function listRuntimeFolderWorkspaces(
  store: FolderWorkspaceStore,
  repo: Repo,
  repoOwnerCount = store.getRepoRegistrations(repo.id).length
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

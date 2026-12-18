import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo, WorktreeOwnership } from '../../../../shared/worktree/types'
import { hasStrongOrcaMetadata } from '../../../../shared/worktree/visibility/ownership'
import { folderUpgradeBridgeOffline } from '../folder-upgrade-worktree-path'
import type { WorktreeVisibilitySourceMatch } from '../../../../shared/worktree/visibility/visibility-sources'

export const META_FLAG_EXISTS = 1
export const META_FLAG_STRONG_ORCA = 2
export const MAX_CACHED_IMPORTED_PATH_REPOS = 512

export function toDetectedListingRepoSnapshot(r: Repo) {
  return {
    id: r.id,
    path: r.path,
    displayName: r.displayName,
    addedAt: r.addedAt,
    kind: r.kind,
    folderUpgradeGitRootPath: r.folderUpgradeGitRootPath,
    worktreeBasePath: r.worktreeBasePath,
    connectionId: r.connectionId,
    executionHostId: r.executionHostId,
    externalWorktreeVisibility: r.externalWorktreeVisibility,
    externalWorktreeVisibilityLegacy: r.externalWorktreeVisibilityLegacy,
    agentWorktreeVisibility: r.agentWorktreeVisibility,
    customWorktreeVisibilitySources: r.customWorktreeVisibilitySources,
    worktreeVisibilitySourcePreferences: r.worktreeVisibilitySourcePreferences,
    // Decided in main: the worker has no offline state of its own (slice 10).
    wslBridgeOffline: folderUpgradeBridgeOffline(r)
  }
}

export type DetectedListingRepoSnapshot = Partial<
  ReturnType<typeof toDetectedListingRepoSnapshot>
> &
  Pick<Repo, 'id' | 'path' | 'displayName' | 'addedAt'>

export type DetectedListingSettingsSnapshot = Pick<
  GlobalSettings,
  'worktreeVisibilityDefaults' | 'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'
>

export type ImportedExternalWorktreePathsSync =
  | { kind: 'empty'; cacheKey: string }
  | { kind: 'cached'; cacheKey: string; revision: number }
  | { kind: 'replace'; cacheKey: string; revision: number; paths: readonly string[] }

export type BuildDetectedGitWorktreesRequest = {
  type: 'listing:buildDetectedGit'
  reqId: number
  repo: DetectedListingRepoSnapshot
  settings: DetectedListingSettingsSnapshot
  gitWorktrees: GitWorktreeInfo[]
  metaFlagsById: Record<string, number>
  importedPaths: ImportedExternalWorktreePathsSync
}

export type WorktreeCatalogInput = Omit<
  BuildDetectedGitWorktreesRequest,
  'type' | 'reqId' | 'importedPaths'
> & {
  importedExternalWorktreePaths?: readonly string[]
}

export type ComputedDetectedGitWorktreeRow = {
  id: string
  gitWorktree: GitWorktreeInfo
  ownership: WorktreeOwnership
  selectedCheckout: boolean
  visible: boolean
  visibilitySource?: WorktreeVisibilitySourceMatch
  automaticDisplayName: string
  branchShort: string
}

export type BuildDetectedGitWorktreesResult = {
  type: 'listing:buildDetectedGitResult'
  reqId: number
  rows: ComputedDetectedGitWorktreeRow[]
  collapsedDuplicates: boolean
}

export type WorktreeCatalogWorkerResponse =
  | BuildDetectedGitWorktreesResult
  | { type: 'listing:buildDetectedGitError'; reqId: number; message: string; code?: string }

export const computeWorktreeListingMetaFlags = (meta: WorktreeMeta | undefined): number =>
  !meta ? 0 : META_FLAG_EXISTS | (hasStrongOrcaMetadata(meta) ? META_FLAG_STRONG_ORCA : 0)

export function setBoundedLruEntry<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key)
  map.set(key, value)
  const oldest = map.size > limit ? map.keys().next() : undefined
  if (oldest && !oldest.done) {
    map.delete(oldest.value)
  }
}

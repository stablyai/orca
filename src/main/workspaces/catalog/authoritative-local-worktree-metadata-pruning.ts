import type { OptionalStorePartsPick } from '../../persistence/loading-store/store-parts'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR, splitWorktreeId } from '#shared/worktree/id'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { Store } from '../../persistence/loading-store/store'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../persistence/tracking-repos/missing-local-worktree-metadata-pruning'
import { worktreesNotProvenRemoved } from '../removal/unlisted-worktree-proof'
import { pruneWorkspaceCleanupScanSnapshots } from '../cleanup/workspace-cleanup-scan-snapshot'
import { pruneWorkspaceSpaceAnalysisSnapshots } from '../space-analysis/workspace-space-analysis-snapshot'
import { isLocalWorktreeScanGenerationCurrent } from './local-worktree-scan-generation'
import { localWorktreePathsExistOrAreUnverifiable } from './local-worktree-path-presence'
import { worktreeRetentionPathComparisonKey } from './worktree-retention-path-comparison'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'

type AuthoritativeLocalMetadataPruneStore = Pick<
  Store,
  'getRepos' | 'pruneSessionlessMissingLocalWorktreeMetadataForRepo' | 'getProfileStorageDirectory'
> &
  OptionalStorePartsPick<{
    metadata: 'selectProbeableLocalWorktreeMetadataCandidates'
    sessions:
      | 'selectRemovableLocalWorktreeSessionOwnersForRepo'
      | 'pruneMissingLocalWorktreeSessionsForRepo'
  }>

export function canPruneAuthoritativeLocalMetadata<
  T extends Partial<AuthoritativeLocalMetadataPruneStore>
>(store: T): store is T & AuthoritativeLocalMetadataPruneStore {
  return (
    typeof store.getRepos === 'function' &&
    typeof store.pruneSessionlessMissingLocalWorktreeMetadataForRepo === 'function' &&
    typeof store.getProfileStorageDirectory === 'function'
  )
}

type AuthoritativeLocalMetadataPruneArgs = {
  store: AuthoritativeLocalMetadataPruneStore
  repo: Repo
  gitWorktrees: readonly GitWorktreeInfo[]
  scan: NativeLocalWorktreeMetadataScanExpectation
  scanGeneration: number
  platform?: NodeJS.Platform
  pathsExistOrAreUnverifiable?: (
    pathValues: readonly string[],
    options?: { signal?: AbortSignal }
  ) => Promise<ReadonlyMap<string, boolean>>
  isCallerCurrent?: () => boolean
  signal?: AbortSignal
}

type AuthoritativeLocalMetadataPruneResult = Readonly<{
  removedWorktreeIds: readonly string[]
  preservedMetadataCandidateIds: ReadonlySet<string>
  scanGenerationCurrent: boolean
}>

/** One native git repo on this computer, as the scan saw it, with every worktree accounted for. */
function isPrunableRepo({
  repo,
  scan,
  repoOwners,
  gitWorktrees,
  platform
}: Pick<AuthoritativeLocalMetadataPruneArgs, 'repo' | 'scan' | 'gitWorktrees'> & {
  repoOwners: readonly Repo[]
  platform: NodeJS.Platform
}): boolean {
  return (
    gitWorktrees.length > 0 &&
    !gitWorktrees.some((worktree) => worktree.uncheckedInWslDistro) &&
    repoOwners.length === 1 &&
    repo.id === scan.repo.id &&
    repo.path === scan.repo.path &&
    !repo.connectionId &&
    !isFolderRepo(repo) &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !(
      platform === 'win32' &&
      (isWslBackedPath(repo.path) || gitWorktrees.some(({ path }) => isWslBackedPath(path)))
    )
  )
}

/** Whether Git still lists a path, in any spelling; the spellings are only worked out when needed. */
function livePathMatcher(
  repo: Repo,
  gitWorktrees: readonly GitWorktreeInfo[],
  platform: NodeJS.Platform
): (pathValue: string) => boolean {
  // Retain the configured main path even if Git canonicalized its symlink.
  const livePaths = new Set([repo.path, ...gitWorktrees.map(({ path }) => path)])
  const keyOf = (pathValue: string) => worktreeRetentionPathComparisonKey(pathValue, platform)
  let livePathKeys: Set<string> | undefined
  return (pathValue) => {
    if (livePaths.has(pathValue)) {
      return true
    }
    livePathKeys ??= new Set([...livePaths].map(keyOf))
    return livePathKeys.has(keyOf(pathValue))
  }
}

/** The folder of a worktree of this repo that Git no longer lists; null when a probe proves nothing. */
function probeablePath(
  worktreeId: string,
  repoId: string,
  platform: NodeJS.Platform,
  isLivePath: (pathValue: string) => boolean
): string | null {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed || parsed.repoId !== repoId) {
    return null
  }
  const { worktreePath } = parsed
  const nativeAbsolute =
    platform === 'win32' ? isWindowsAbsolutePathLike(worktreePath) : worktreePath.startsWith('/')
  const provesNothing =
    !nativeAbsolute ||
    isWslBackedPath(worktreePath) ||
    worktreeId.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR) ||
    isLivePath(worktreePath)
  return provesNothing ? null : worktreePath
}

export async function pruneMetadataMissingFromAuthoritativeLocalScan({
  store,
  repo,
  gitWorktrees,
  scan,
  scanGeneration,
  platform = process.platform,
  pathsExistOrAreUnverifiable = localWorktreePathsExistOrAreUnverifiable,
  isCallerCurrent = () => true,
  signal
}: AuthoritativeLocalMetadataPruneArgs): Promise<AuthoritativeLocalMetadataPruneResult> {
  const result = (
    removedWorktreeIds: readonly string[],
    scanGenerationCurrent: boolean
  ): AuthoritativeLocalMetadataPruneResult => {
    const removedIds = new Set(removedWorktreeIds)
    const preservedMetadataCandidateIds = new Set(
      scan.metadata.map(({ worktreeId }) => worktreeId).filter((id) => !removedIds.has(id))
    )
    return {
      removedWorktreeIds,
      preservedMetadataCandidateIds,
      scanGenerationCurrent
    }
  }
  const generationCurrent = () => isLocalWorktreeScanGenerationCurrent(repo.id, scanGeneration)
  const repoOwners = store.getRepos().filter((candidate) => candidate.id === repo.id)
  // A WSL move can hide live paths temporarily; defer pruning until it settles.
  if (
    isWslMoveRepoBlocked(repo) ||
    !generationCurrent() ||
    !isCallerCurrent() ||
    !isPrunableRepo({ repo, scan, repoOwners, gitWorktrees, platform })
  ) {
    return result([], generationCurrent())
  }

  // Advisory eligibility shrinks stat fan-out; deletion still rechecks authoritatively (#17775).
  const removableCandidates =
    store.parts?.metadata?.selectProbeableLocalWorktreeMetadataCandidates?.(scan) ?? scan.metadata
  // Saved session state of a deleted worktree outlives its metadata; probe those owners too.
  const rawSessionCandidates =
    store.parts?.sessions?.selectRemovableLocalWorktreeSessionOwnersForRepo?.(repo.id) ?? []
  if (removableCandidates.length === 0 && rawSessionCandidates.length === 0) {
    return result([], generationCurrent())
  }

  const isLivePath = livePathMatcher(repo, gitWorktrees, platform)
  const probeable = (worktreeId: string) => probeablePath(worktreeId, repo.id, platform, isLivePath)
  const probeCandidates = removableCandidates.flatMap((metadata) => {
    const pathValue = probeable(metadata.worktreeId)
    return pathValue ? [{ metadata, pathValue }] : []
  })
  const sessionCandidates = rawSessionCandidates.flatMap((worktreeId) => {
    const pathValue = probeable(worktreeId)
    return pathValue ? [{ worktreeId, pathValue }] : []
  })
  if (probeCandidates.length === 0 && sessionCandidates.length === 0) {
    return result([], generationCurrent())
  }
  const probePaths = new Set(
    [...probeCandidates, ...sessionCandidates].map(({ pathValue }) => pathValue)
  )
  const presenceByPath = await pathsExistOrAreUnverifiable([...probePaths], { signal })
  if (!generationCurrent() || !isCallerCurrent()) {
    return result([], generationCurrent())
  }
  let missingSessionIds = sessionCandidates.flatMap(({ worktreeId, pathValue }) =>
    presenceByPath.get(pathValue) === false ? [worktreeId] : []
  )
  let missingMetadata = probeCandidates.flatMap(({ metadata, pathValue }) =>
    presenceByPath.get(pathValue) === false ? [metadata] : []
  )
  // The folder of an unplugged drive is missing too.
  const kept = new Set(
    await worktreesNotProvenRemoved(repo, [
      ...new Set([...missingSessionIds, ...missingMetadata.map(({ worktreeId }) => worktreeId)])
    ])
  )
  missingSessionIds = missingSessionIds.filter((id) => !kept.has(id))
  missingMetadata = missingMetadata.filter(({ worktreeId }) => !kept.has(worktreeId))
  if (missingMetadata.length === 0 && missingSessionIds.length === 0) {
    return result([], generationCurrent())
  }

  // Path probes yield, allowing a WSL move to begin after the entry guard.
  if (!generationCurrent() || !isCallerCurrent() || isWslMoveRepoBlocked(repo)) {
    return result([], generationCurrent())
  }
  const releasedIds = new Set(
    missingSessionIds.length > 0
      ? (store.parts?.sessions?.pruneMissingLocalWorktreeSessionsForRepo?.(
          scan,
          missingSessionIds
        ) ?? [])
      : []
  )
  if (releasedIds.size > 0) {
    // The advisory filter skipped these rows while a session still owned them.
    const probedIds = new Set(probeCandidates.map(({ metadata }) => metadata.worktreeId))
    missingMetadata = [
      ...missingMetadata,
      ...scan.metadata.filter(
        ({ worktreeId }) => releasedIds.has(worktreeId) && !probedIds.has(worktreeId)
      )
    ]
  }
  const removedIds =
    missingMetadata.length > 0
      ? store.pruneSessionlessMissingLocalWorktreeMetadataForRepo(scan, missingMetadata)
      : []
  if (removedIds.length > 0) {
    const snapshotDirectory = store.getProfileStorageDirectory()
    const targets: {
      worktreeId: string
      executionHostId: typeof LOCAL_EXECUTION_HOST_ID
    }[] = removedIds.map((worktreeId) => ({
      worktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }))
    void pruneWorkspaceCleanupScanSnapshots(snapshotDirectory, targets)
    void pruneWorkspaceSpaceAnalysisSnapshots(snapshotDirectory, targets)
    for (const worktreeId of removedIds) {
      agentHookServer.dropStatusEntriesForRemovedWorktree(worktreeId, LOCAL_EXECUTION_HOST_ID)
    }
  }
  return result(removedIds, generationCurrent())
}

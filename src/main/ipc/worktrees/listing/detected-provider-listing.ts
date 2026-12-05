import {
  projectPendingWorktreeRemovals,
  snapshotPendingWorktreeRemovals,
  withUnregisteredRemovalCheckouts
} from '../../../workspaces/removal/worktree-removal-listing'
import {
  getRepoDialableSshTargetId,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '../../../../shared/worktree/types'
import { getRepoKind, isFolderRepo } from '../../../../shared/repository/repo-kind'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import type { DirectSshDetectedWorktreeRequest } from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { isAdmissibleDirectSshAuthority } from '../../../../shared/remote-runtime/ssh/ssh-retained-payload-admission'
import {
  buildDetectedGitWorktrees,
  createSshWorktreeMetaIndex,
  listDisconnectedSshWorktrees
} from './ssh-worktree-fallback'
import { buildDetectedGitWorktreesAsync } from './hosted-detected-git-worktrees'
import { preferStoredWindowsWorktreeSpelling } from '../../../workspaces/catalog/windows-worktree-id-spelling'
import {
  buildDisconnectedDetectedWorktrees,
  buildFolderDetectedWorktrees
} from './folder-workspace-catalog'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'
import { getFolderWorkspaceRootId } from '../folder-workspace-model'
import {
  findExactRepoOwner,
  hasConflictingStoredWorktreeOwner,
  isCapturedRepoCurrent
} from './worktree-host-ownership'
import {
  applyFreshDetectedWorktreeScanSideEffects,
  listDetectedGitWorktrees
} from './detected-worktree-scan-cache'
import {
  getLocalWorktreeCatalogVersion,
  isLocalWorktreeScanGenerationCurrent,
  localWorktreeCatalogVersionAt
} from '../../../workspaces/catalog/local-worktree-scan-generation'
import {
  describeWorktreeScanFailure,
  loggedWorktreeListFailures,
  warnOnce
} from './worktree-listing-diagnostics'
import { readAllWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { classifyWorktreeScanFailure } from '../../../../shared/worktree/catalog/worktree-scan-failure'
import { scanUntilNotOvertaken, SUPERSEDED_SCAN_RESCANS } from './overtaken-scan-rerun'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import { releaseWslStoppedWorktreeRescan } from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import { isUnavailableWorktreeCatalogRoot } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { listUnavailableLocalWorktrees } from './unavailable-local-worktree-listing'
import {
  rescanWorktreesWhenWslDistroRuns,
  wslDistroNotRunningForScanFailure
} from './wsl-stopped-worktree-listing'

// Partial stores (tests, embedders) may not publish workspace metadata; their listings carry no stamp.
function readWorkspaceMetadataCursor(store: {
  getWorkspaceMetadataCursor?: () => { epoch: string; seq: number }
}): { epoch: string; seq: number } | undefined {
  return store.getWorkspaceMetadataCursor?.()
}

export async function listDetectedWorktreesForCapturedRepo(
  store: Store,
  repo: Repo,
  isCurrent: () => boolean,
  providerAbort?: { signal: AbortSignal; status: () => 'canceled' | 'timed-out' },
  overtakenRescans = 0
): Promise<DetectedWorktreeListResult | { providerAbortStatus: 'canceled' | 'timed-out' } | null> {
  // Unserved SSH ownership permits metadata listing only, never local Git.
  const repoKind = getRepoKind(repo)
  const connectionId = getRepoDialableSshTargetId(repo)
  const abortedResult = () =>
    providerAbort?.signal.aborted
      ? ({ providerAbortStatus: providerAbort.status() } as const)
      : undefined
  const readRepoAllMeta = () => readAllWorktreeMetaForRepo(store, repo)
  // Read with the metadata, so clients can tell which published metadata records this listing includes.
  const workspaceMetadata = readWorkspaceMetadataCursor(store)

  try {
    // Folder rows are read synchronously, leaving no mutation window that needs a re-scan.
    if (isFolderRepo(repo)) {
      if (!isCurrent()) {
        return null
      }
      const rootId = getFolderWorkspaceRootId(repo)
      const instancePrefix = `${rootId}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
      const folderWorkspaceIds: string[] = []
      const allWorktreeMeta = store.getAllWorktreeMeta()
      for (const worktreeId in allWorktreeMeta) {
        if (
          (worktreeId === rootId || worktreeId.startsWith(instancePrefix)) &&
          Object.hasOwn(allWorktreeMeta, worktreeId)
        ) {
          folderWorkspaceIds.push(worktreeId)
        }
      }
      if (hasConflictingStoredWorktreeOwner(store, repo, folderWorkspaceIds)) {
        return {
          repoId: repo.id,
          repoKind,
          authoritative: false,
          source: 'metadata-fallback',
          worktrees: [],
          catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
          ...(workspaceMetadata ? { workspaceMetadata } : {})
        }
      }
      return {
        repoId: repo.id,
        repoKind,
        authoritative: true,
        source: 'git',
        catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
        ...(workspaceMetadata ? { workspaceMetadata } : {}),
        worktrees: projectWorktreeLineageWithHostPeers(
          store,
          repo,
          buildFolderDetectedWorktrees(store, repo)
        )
      }
    }
    if (connectionId) {
      const aborted = abortedResult()
      if (aborted) {
        return aborted
      }
      if (!isCurrent()) {
        return null
      }
      const worktrees = listDisconnectedSshWorktrees(
        store,
        repo,
        createSshWorktreeMetaIndex(Object.entries(readRepoAllMeta()))
      )
      return {
        repoId: repo.id,
        repoKind,
        authoritative: false,
        source: 'metadata-fallback',
        worktrees: buildDisconnectedDetectedWorktrees(store, repo, worktrees),
        catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
        ...(workspaceMetadata ? { workspaceMetadata } : {})
      }
    }
    const pendingAtScan = snapshotPendingWorktreeRemovals()
    const scan = await scanUntilNotOvertaken(
      repo.id,
      () => listDetectedGitWorktrees(store, repo),
      () => isCurrent() && !providerAbort?.signal.aborted
    )
    // Stale rejection preserves client rows; non-authoritative replacement could hide newly created worktrees.
    if (scan.superseded) {
      return abortedResult() ?? null
    }
    const { fresh: freshScan, sideEffectToken, metadataPrune, hygieneDue } = scan
    // Before pruning or ids: WSL and Windows git spell one drive path differently, and a runtime switch must not re-key it.
    const gitWorktrees = preferStoredWindowsWorktreeSpelling(repo, scan.gitWorktrees, () =>
      Object.keys(readRepoAllMeta())
    )
    const localRows = await withUnregisteredRemovalCheckouts(
      repo.id,
      withoutInFlightWorktreeCreates(repo.id, gitWorktrees)
    )
    const aborted = abortedResult()
    if (aborted) {
      return aborted
    }
    if (!isCurrent()) {
      return null
    }
    const listedWorktreeIds = gitWorktrees.map((worktree) => `${repo.id}::${worktree.path}`)
    if (hasConflictingStoredWorktreeOwner(store, repo, listedWorktreeIds)) {
      return {
        repoId: repo.id,
        repoKind,
        authoritative: false,
        source: 'metadata-fallback',
        worktrees: [],
        catalogVersion: localWorktreeCatalogVersionAt(scan.generation),
        ...(workspaceMetadata ? { workspaceMetadata } : {})
      }
    }
    if (freshScan) {
      await applyFreshDetectedWorktreeScanSideEffects(store, repo, gitWorktrees, metadataPrune, {
        isCurrent: () => isCurrent() && !providerAbort?.signal.aborted,
        sideEffectToken,
        signal: providerAbort?.signal,
        ...(hygieneDue === undefined ? {} : { hygieneDue })
      })
      const aborted = abortedResult()
      if (aborted) {
        return aborted
      }
      if (!isCurrent()) {
        return null
      }
    }
    const hostId = getRepoExecutionHostId(repo)
    const resolveLiveRepo = (): Repo | undefined =>
      isCapturedRepoCurrent(store, repo, hostId)
        ? findExactRepoOwner(store, repo.id, hostId)
        : undefined
    const scanStillCurrent = (): boolean =>
      isLocalWorktreeScanGenerationCurrent(repo.id, scan.generation) &&
      (!scan.authorityCurrent || scan.authorityCurrent())
    const rerunIfOvertaken = () => {
      const next =
        !providerAbort?.signal.aborted && isCurrent() && overtakenRescans < SUPERSEDED_SCAN_RESCANS
          ? resolveLiveRepo()
          : undefined
      return next
        ? listDetectedWorktreesForCapturedRepo(
            store,
            next,
            isCurrent,
            providerAbort,
            overtakenRescans + 1
          )
        : (abortedResult() ?? null)
    }
    if (!scanStillCurrent()) {
      return await rerunIfOvertaken()
    }
    const liveRepo = resolveLiveRepo()
    if (!liveRepo) {
      return abortedResult() ?? null
    }
    const detected = await buildDetectedGitWorktreesAsync(store, liveRepo, localRows, {
      isCurrent: () => !providerAbort?.signal.aborted && isCurrent() && scanStillCurrent(),
      fallback: () => buildDetectedGitWorktrees(store, liveRepo, localRows)
    })
    if (detected === null) {
      return await rerunIfOvertaken()
    }
    loggedWorktreeListFailures.delete(`${repo.id}:${repo.path}`)
    releaseWslStoppedWorktreeRescan(repo.id)
    // Rows describe scan-start generation, which clients order against applied create/remove replies.
    return {
      repoId: repo.id,
      repoKind,
      authoritative: true,
      source: 'git',
      catalogVersion: localWorktreeCatalogVersionAt(scan.generation),
      ...(workspaceMetadata ? { workspaceMetadata } : {}),
      worktrees: projectPendingWorktreeRemovals(
        detected,
        (worktree) => worktree.id,
        true,
        pendingAtScan
      )
    }
  } catch (err) {
    const aborted = abortedResult()
    if (aborted) {
      return aborted
    }
    if (!isCurrent()) {
      return null
    }
    // Retained rows need their scan-failure cause to explain why they are unavailable.
    const unavailableReason = describeWorktreeScanFailure(err)
    const failureKind = classifyWorktreeScanFailure(unavailableReason)
    // A distro the gate would not start (E9) is expected: keep stored rows and re-list once it runs.
    const wslDistroStopped = wslDistroNotRunningForScanFailure(err)
    if (wslDistroStopped) {
      rescanWorktreesWhenWslDistroRuns(repo.id, wslDistroStopped.distro)
      return {
        repoId: repo.id,
        repoKind,
        authoritative: false,
        source: 'metadata-fallback',
        worktrees: listUnavailableLocalWorktrees(store, repo, readRepoAllMeta()),
        unavailableReason,
        failureKind,
        wslDistroStopped,
        catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
        ...(workspaceMetadata ? { workspaceMetadata } : {})
      }
    }
    warnOnce(
      loggedWorktreeListFailures,
      `${repo.id}:${repo.path}`,
      `[worktrees] failed to list detected worktrees for repo "${repo.displayName}" (${repo.id}) at ${repo.path}`,
      err
    )
    return {
      repoId: repo.id,
      repoKind,
      authoritative: false,
      source: 'metadata-fallback',
      worktrees: isUnavailableWorktreeCatalogRoot(err)
        ? listUnavailableLocalWorktrees(store, repo, readRepoAllMeta())
        : [],
      unavailableReason,
      failureKind,
      catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
      ...(workspaceMetadata ? { workspaceMetadata } : {})
    }
  }
}

export function hasValidDirectSshAuthority(
  args: DirectSshDetectedWorktreeRequest
): args is DirectSshDetectedWorktreeRequest {
  return isAdmissibleDirectSshAuthority(args.expectedAuthority)
}

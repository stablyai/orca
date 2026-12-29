import { wslBridgeOfflineRefusalDistro } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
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
import type { DirectSshDetectedWorktreeRequest } from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { isAdmissibleDirectSshAuthority } from '../../../../shared/remote-runtime/ssh/ssh-retained-payload-admission'
import {
  buildDetectedGitWorktrees,
  createSshWorktreeMetaIndex,
  listDisconnectedSshWorktrees
} from './ssh-worktree-fallback'
import { buildDetectedGitWorktreesAsync } from './hosted-detected-git-worktrees'
import {
  buildDisconnectedDetectedWorktrees,
  listFolderRepoWorktrees
} from './folder-workspace-catalog'
import {
  findExactRepoOwner,
  hasConflictingStoredWorktreeOwner,
  isCapturedRepoCurrent
} from '../../../workspaces/catalog/worktree-host-ownership'
import {
  applyFreshDetectedWorktreeScanSideEffects,
  listDetectedGitWorktrees
} from '../../../workspaces/catalog/detected-worktree-scan-cache'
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
import { scanUntilNotOvertaken } from '../../../workspaces/catalog/overtaken-scan-rerun'
import { keptUnlistedWorktreeIds } from '../../../workspaces/removal/kept-unlisted-worktrees'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import { releaseWslStoppedWorktreeRescan } from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import { isUnavailableWorktreeCatalogRoot } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { WorktreeRecordsUnreadableError } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { listUnavailableLocalWorktrees } from './unavailable-local-worktree-listing'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'
import { wslDistrosInUseBy } from '../../filesystem/wsl-distro-still-used'
import {
  captureWslRescanLifetime,
  overtakenWorktreeRelist,
  rescanWorktreesWhenBridgeOnline,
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
  providerAbort?: { signal: AbortSignal; status: () => 'canceled' | 'timed-out' }
): Promise<DetectedWorktreeListResult | { providerAbortStatus: 'canceled' | 'timed-out' } | null> {
  const rescanLive = captureWslRescanLifetime()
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
  const metaFallback = (
    worktrees: DetectedWorktreeListResult['worktrees'],
    extra?: Partial<DetectedWorktreeListResult>
  ): DetectedWorktreeListResult => ({
    repoId: repo.id,
    repoKind,
    authoritative: false,
    source: 'metadata-fallback',
    worktrees,
    catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
    ...(workspaceMetadata ? { workspaceMetadata } : {}),
    ...extra
  })

  try {
    // Folder rows are read synchronously, leaving no mutation window that needs a re-scan.
    if (isFolderRepo(repo)) {
      if (!isCurrent()) {
        return null
      }
      const worktrees = listFolderRepoWorktrees(store, repo)
      if (!worktrees) {
        return metaFallback([])
      }
      return {
        repoId: repo.id,
        repoKind,
        authoritative: true,
        source: 'git',
        catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
        ...(workspaceMetadata ? { workspaceMetadata } : {}),
        worktrees
      }
    }
    if (connectionId) {
      const aborted = abortedResult()
      if (aborted || !isCurrent()) {
        return aborted ?? null
      }
      const worktrees = listDisconnectedSshWorktrees(
        store,
        repo,
        createSshWorktreeMetaIndex(Object.entries(readRepoAllMeta()))
      )
      return metaFallback(buildDisconnectedDetectedWorktrees(store, repo, worktrees))
    }
    const hostId = getRepoExecutionHostId(repo)
    const resolveLiveRepo = (): Repo | undefined =>
      isCapturedRepoCurrent(store, repo, hostId)
        ? findExactRepoOwner(store, repo.id, hostId)
        : undefined
    type AttemptOutcome =
      | { superseded: true }
      | {
          superseded: false
          result:
            | DetectedWorktreeListResult
            | { providerAbortStatus: 'canceled' | 'timed-out' }
            | null
        }
    let activeRepo = repo
    const supersedeOrStop = (): AttemptOutcome => {
      const aborted = abortedResult()
      if (aborted || !isCurrent()) {
        return { superseded: false, result: aborted ?? null }
      }
      const next = resolveLiveRepo()
      if (!next) {
        return { superseded: false, result: null }
      }
      activeRepo = next
      return { superseded: true }
    }
    const attempt = await scanUntilNotOvertaken<AttemptOutcome>(
      repo.id,
      async (): Promise<AttemptOutcome> => {
        const pendingAtScan = snapshotPendingWorktreeRemovals()
        const scan = await listDetectedGitWorktrees(store, activeRepo)
        if (scan.superseded) {
          return supersedeOrStop()
        }
        const { gitWorktrees, fresh: freshScan, sideEffectToken, metadataPrune, hygieneDue } = scan
        const localRows = await withUnregisteredRemovalCheckouts(
          activeRepo.id,
          withoutInFlightWorktreeCreates(activeRepo.id, gitWorktrees)
        )
        const keptWorktreeIds = await keptUnlistedWorktreeIds(store, activeRepo, localRows)
        const aborted = abortedResult()
        if (aborted || !isCurrent()) {
          return { superseded: false, result: aborted ?? null }
        }
        const listedWorktreeIds = gitWorktrees.map(
          (worktree) => `${activeRepo.id}::${worktree.path}`
        )
        if (hasConflictingStoredWorktreeOwner(store, activeRepo, listedWorktreeIds)) {
          return {
            superseded: false,
            result: {
              repoId: activeRepo.id,
              repoKind,
              authoritative: false,
              source: 'metadata-fallback',
              worktrees: [],
              catalogVersion: localWorktreeCatalogVersionAt(scan.generation),
              ...(workspaceMetadata ? { workspaceMetadata } : {})
            }
          }
        }
        if (freshScan) {
          await applyFreshDetectedWorktreeScanSideEffects(
            store,
            activeRepo,
            gitWorktrees,
            metadataPrune,
            {
              isCurrent: () => isCurrent() && !providerAbort?.signal.aborted,
              sideEffectToken,
              signal: providerAbort?.signal,
              ...(hygieneDue === undefined ? {} : { hygieneDue })
            }
          )
          const abortedAfter = abortedResult()
          if (abortedAfter || !isCurrent()) {
            return { superseded: false, result: abortedAfter ?? null }
          }
        }
        const scanStillCurrent = (): boolean =>
          isLocalWorktreeScanGenerationCurrent(activeRepo.id, scan.generation) &&
          (!scan.authorityCurrent || scan.authorityCurrent())
        if (!scanStillCurrent()) {
          return supersedeOrStop()
        }
        const liveRepo = resolveLiveRepo()
        if (!liveRepo) {
          return { superseded: false, result: abortedResult() ?? null }
        }
        const detected = await buildDetectedGitWorktreesAsync(store, liveRepo, localRows, {
          isCurrent: () => !providerAbort?.signal.aborted && isCurrent() && scanStillCurrent(),
          fallback: () => buildDetectedGitWorktrees(store, liveRepo, localRows)
        })
        if (detected === null) {
          return supersedeOrStop()
        }
        loggedWorktreeListFailures.delete(`${activeRepo.id}:${activeRepo.path}`)
        overtakenWorktreeRelist.listed(activeRepo.id)
        if (rescanLive()) {
          const unchecked = gitWorktrees.find(
            (worktree) => typeof worktree.uncheckedInWslDistro === 'string'
          )
          if (typeof unchecked?.uncheckedInWslDistro === 'string') {
            rescanWorktreesWhenWslDistroRuns(activeRepo.id, unchecked.uncheckedInWslDistro)
          } else {
            releaseWslStoppedWorktreeRescan(activeRepo.id)
          }
        }
        // Rows describe scan-start generation, which clients order against applied create/remove replies.
        return {
          superseded: false,
          result: {
            repoId: activeRepo.id,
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
            ),
            ...(keptWorktreeIds.length > 0 ? { keptWorktreeIds } : {})
          }
        }
      },
      () => isCurrent() && !providerAbort?.signal.aborted
    )
    if (!attempt.superseded) {
      return attempt.result
    }
    const aborted = abortedResult()
    if (!aborted && isCurrent()) {
      overtakenWorktreeRelist.overtaken(repo.id)
    }
    // Stale rejection preserves client rows; non-authoritative replacement could hide newly created worktrees.
    return aborted ?? null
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
    // A distro the gate would not start, or an offline bridge, is expected: keep stored rows
    // (so each can still be removed from Orca), and re-list once the distro runs or the bridge is back.
    const wslDistroStopped = wslDistroNotRunningForScanFailure(err)
    if (wslDistroStopped || wslBridgeOfflineRefusalDistro(err) !== null) {
      if (rescanLive()) {
        if (wslDistroStopped) {
          rescanWorktreesWhenWslDistroRuns(repo.id, wslDistroStopped.distro)
        } else {
          rescanWorktreesWhenBridgeOnline(repo.id)
        }
        if (wslDistroStopped?.state === 'unverifiable') {
          // Its list failed and nothing else may ask again; this lists on a slow poll, which drains the re-scan.
          void broadcastWhenRefusedWslDistroRuns(err, {
            key: 'worktree-scan',
            inUse: wslDistrosInUseBy(store)
          })
        }
      }
      return metaFallback(listUnavailableLocalWorktrees(store, repo, readRepoAllMeta()), {
        unavailableReason,
        failureKind,
        wslDistroStopped: wslDistroStopped ?? undefined
      })
    }
    warnOnce(
      loggedWorktreeListFailures,
      `${repo.id}:${repo.path}`,
      `[worktrees] failed to list detected worktrees for repo "${repo.displayName}" (${repo.id}) at ${repo.path}`,
      err
    )
    return metaFallback(
      isUnavailableWorktreeCatalogRoot(err) || err instanceof WorktreeRecordsUnreadableError
        ? listUnavailableLocalWorktrees(store, repo, readRepoAllMeta())
        : [],
      { unavailableReason, failureKind }
    )
  }
}

export function hasValidDirectSshAuthority(
  args: DirectSshDetectedWorktreeRequest
): args is DirectSshDetectedWorktreeRequest {
  return isAdmissibleDirectSshAuthority(args.expectedAuthority)
}

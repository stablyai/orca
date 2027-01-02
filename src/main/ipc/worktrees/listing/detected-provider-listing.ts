import {
  projectPendingWorktreeRemovals,
  snapshotPendingWorktreeRemovals,
  withUnregisteredRemovalCheckouts
} from '../../../workspaces/removal/worktree-removal-listing'
import {
  getRepoDialableSshTargetId,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import type { DirectSshDetectedWorktreeRequest } from '#shared/worktree/catalog/detected-worktree-provider-contract'
import { isAdmissibleDirectSshAuthority } from '#shared/remote-runtime/ssh/ssh-retained-payload-admission'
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
import { loggedWorktreeListFailures } from './worktree-listing-diagnostics'
import { readAllWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { scanUntilNotOvertaken } from '../../../workspaces/catalog/overtaken-scan-rerun'
import { keptUnlistedWorktreeIds } from '../../../workspaces/removal/kept-unlisted-worktrees'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import { releaseWslStoppedWorktreeRescan } from '../../../wsl/discovery/wsl-stopped-worktree-rescan-registry'
import { listWorktreesAfterScanFailure } from './failed-worktree-scan-listing'
import {
  captureWslRescanLifetime,
  overtakenWorktreeRelist,
  rescanWorktreesWhenWslDistroRuns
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
        const {
          gitWorktrees,
          selectedCheckoutCanonicalPath,
          fresh: freshScan,
          sideEffectToken,
          metadataPrune,
          hygieneDue
        } = scan
        const localRows = await withUnregisteredRemovalCheckouts(
          activeRepo.id,
          withoutInFlightWorktreeCreates(activeRepo.id, gitWorktrees),
          { repo: activeRepo, store }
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
          fallback: () =>
            buildDetectedGitWorktrees(
              store,
              liveRepo,
              localRows,
              undefined,
              selectedCheckoutCanonicalPath
            ),
          selectedCheckoutCanonicalPath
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
    const { worktrees, failure } = listWorktreesAfterScanFailure(store, repo, err, rescanLive)
    return metaFallback(worktrees, failure)
  }
}

export function hasValidDirectSshAuthority(
  args: DirectSshDetectedWorktreeRequest
): args is DirectSshDetectedWorktreeRequest {
  return isAdmissibleDirectSshAuthority(args.expectedAuthority)
}

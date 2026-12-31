import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import { wslBridgeOfflineRefusalDistro } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { classifyWorktreeScanFailure } from '#shared/worktree/catalog/worktree-scan-failure'
import { WorktreeRecordsUnreadableError } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { readAllWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { isUnavailableWorktreeCatalogRoot } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { wslDistrosInUseBy } from '../../filesystem/wsl-distro-still-used'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'
import { listUnavailableLocalWorktrees } from './unavailable-local-worktree-listing'
import {
  describeWorktreeScanFailure,
  loggedWorktreeListFailures,
  warnOnce
} from './worktree-listing-diagnostics'
import {
  rescanWorktreesWhenBridgeOnline,
  rescanWorktreesWhenWslDistroRuns,
  wslDistroNotRunningForScanFailure
} from './wsl-stopped-worktree-listing'

type FailedScanListing = {
  worktrees: DetectedWorktreeListResult['worktrees']
  /** Why the scan failed; rows that stay need it to explain why they are unavailable. */
  failure: Pick<
    DetectedWorktreeListResult,
    'unavailableReason' | 'failureKind' | 'wslDistroStopped'
  >
}

/** The rows to show after a scan failed, and why. Also warns once, or re-lists when WSL is back. */
export function listWorktreesAfterScanFailure(
  store: Store,
  repo: Repo,
  error: unknown,
  rescanLive: () => boolean
): FailedScanListing {
  const unavailableReason = describeWorktreeScanFailure(error)
  const failureKind = classifyWorktreeScanFailure(unavailableReason)
  const storedRows = () =>
    listUnavailableLocalWorktrees(store, repo, readAllWorktreeMetaForRepo(store, repo))
  // A distro the gate would not start, or an offline bridge, is expected: keep stored rows
  // (so each can still be removed from Orca), and re-list once the distro runs or the bridge is back.
  const wslDistroStopped = wslDistroNotRunningForScanFailure(error)
  if (wslDistroStopped || wslBridgeOfflineRefusalDistro(error) !== null) {
    if (rescanLive()) {
      rescanWhenWslIsBack(store, repo, error, wslDistroStopped)
    }
    return {
      worktrees: storedRows(),
      failure: {
        unavailableReason,
        failureKind,
        wslDistroStopped: wslDistroStopped ?? undefined
      }
    }
  }
  warnOnce(
    loggedWorktreeListFailures,
    `${repo.id}:${repo.path}`,
    `[worktrees] failed to list detected worktrees for repo "${repo.displayName}" (${repo.id}) at ${repo.path}`,
    error
  )
  const repoOrRecordsUnreadable =
    isUnavailableWorktreeCatalogRoot(error) || error instanceof WorktreeRecordsUnreadableError
  return {
    worktrees: repoOrRecordsUnreadable ? storedRows() : [],
    failure: { unavailableReason, failureKind }
  }
}

function rescanWhenWslIsBack(
  store: Store,
  repo: Repo,
  error: unknown,
  stopped: ReturnType<typeof wslDistroNotRunningForScanFailure>
): void {
  if (!stopped) {
    rescanWorktreesWhenBridgeOnline(repo.id)
    return
  }
  rescanWorktreesWhenWslDistroRuns(repo.id, stopped.distro)
  if (stopped.state === 'unverifiable') {
    // Its list failed and nothing else may ask again; this lists on a slow poll, which drains the re-scan.
    void broadcastWhenRefusedWslDistroRuns(error, {
      key: 'worktree-scan',
      inUse: wslDistrosInUseBy(store)
    })
  }
}

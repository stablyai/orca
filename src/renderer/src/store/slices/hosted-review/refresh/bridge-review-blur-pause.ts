import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  isLocalExecutionHost
} from '../../../../../../shared/execution-host/execution-host'
import { onWindowActiveChange, readWindowActive } from '@/lib/window-activity/use-window-active'
import { reviewRefreshIntervalMs } from '../../../../../../shared/source-control/hosted-review/review-refresh-policy'
import type { PRAutoRefreshCadence } from '../../../../../../shared/source-control/hosted-review/review-refresh-policy'
import { hostPRAutoRefreshCadence } from '@/store/github/refresh/remote-host-pr-auto-refresh-cadence'
import { getPRRefreshOwnerRuntimeEnvironmentId } from '@/store/github/repositories/repository-routing'
import type { VisibleHostedReviewRefreshTarget } from './visible-hosted-review-refresh-scheduler'

// Why: each legacy-bridge wsl.exe leaks a wslhost.exe (#53572), so its polls pause on blur; delete with the bridge.
type BridgeRepoInput =
  | { path: string; connectionId?: string | null; executionHostId?: string | null }
  | null
  | undefined

export function isBridgeReviewRepo(repo: BridgeRepoInput): boolean {
  return !!repo && isLocalExecutionHost(getRepoExecutionHostId(repo)) && isWslUncPath(repo.path)
}

/** True only once main has reported the whole window inactive; unknown counts as active. */
export function isWindowInactive(): boolean {
  return readWindowActive() === false
}

// Marks a refresh target built for `repo`, so the 300-line builder stays within budget.
export function withBridgeFlag(
  repo: BridgeRepoInput,
  target: VisibleHostedReviewRefreshTarget
): VisibleHostedReviewRefreshTarget {
  target.bridge = isBridgeReviewRepo(repo)
  return target
}

// Only rows the Default cadence times are paused: re-showing an untimed (settled, or Off/stretched
// cadence) row counts as a fresh exposure and would read it on every reactivation.
function pausableTimedRow(cadence: PRAutoRefreshCadence | undefined, intervalMs: number | null) {
  return (cadence ?? 'default') === 'default' && intervalMs !== null
}

type ReportRow = {
  repo: BridgeRepoInput
  selected: boolean
  candidate: Parameters<typeof getPRRefreshOwnerRuntimeEnvironmentId>[0] & {
    cachedPRState?: Parameters<typeof reviewRefreshIntervalMs>[0]['state']
    cachedChecksStatus?: Parameters<typeof reviewRefreshIntervalMs>[0]['checksStatus']
    cachedHasPR?: boolean | null
  }
}

function isPausableBridgeRow({ repo, selected, candidate }: ReportRow): boolean {
  if (!isBridgeReviewRepo(repo)) {
    return false
  }
  const cadence = hostPRAutoRefreshCadence(getPRRefreshOwnerRuntimeEnvironmentId(candidate))
  const input = {
    state: candidate.cachedPRState,
    checksStatus: candidate.cachedChecksStatus,
    hasReview: candidate.cachedHasPR,
    selected
  }
  return pausableTimedRow(cadence, reviewRefreshIntervalMs(input, 'default'))
}

/** Drops timed bridge rows from the visible report main polls while the window is inactive. */
export function dropBridgeWhileInactive<T extends ReportRow>(items: T[]): T[] {
  // Check bridge rows first so windows without any never start main's active relay.
  return items.some(isPausableBridgeRow) && isWindowInactive()
    ? items.filter((item) => !isPausableBridgeRow(item))
    : items
}

// On refocus the scheduler re-adds bridge targets and reads only those older than their interval.
export function pauseBridgeTargetsWhileBlurred(scheduler: {
  update: (targets: readonly VisibleHostedReviewRefreshTarget[]) => void
}): {
  update: (targets: readonly VisibleHostedReviewRefreshTarget[]) => void
  setFocused: (focused: boolean) => void
} {
  let focused = true
  let latest: readonly VisibleHostedReviewRefreshTarget[] = []
  const apply = (): void =>
    scheduler.update(
      focused
        ? latest
        : latest.filter((t) => !(t.bridge && pausableTimedRow(t.cadence, t.intervalMs)))
    )
  return {
    update(targets) {
      latest = targets
      apply()
    },
    setFocused(next) {
      if (next !== focused) {
        focused = next
        apply()
      }
    }
  }
}

/** Follows main's whole-window active report, so moving into a webview does not count as blur. */
export function trackWindowActive(setFocused: (focused: boolean) => void): () => void {
  const check = (): void => setFocused(!isWindowInactive())
  check()
  return onWindowActiveChange(check)
}

/** Re-reports on window active changes, subscribing only when a visible row can be paused. */
export function followActiveForBridgeRows(
  rows: readonly ReportRow[],
  onChange: () => void
): () => void {
  return rows.some(isPausableBridgeRow) ? onWindowActiveChange(onChange) : () => {}
}

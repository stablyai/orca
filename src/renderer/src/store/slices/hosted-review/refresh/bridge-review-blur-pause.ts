import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  isLocalExecutionHost
} from '../../../../../../shared/execution-host/execution-host'
import { onWindowActiveChange, readWindowActive } from '@/lib/window-activity/use-window-active'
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

/** Drops bridge workspaces from a visible report while the window is inactive. */
export function dropBridgeWhileInactive<T extends { repo: BridgeRepoInput }>(items: T[]): T[] {
  // Check bridge rows first so windows without any never start main's active relay.
  return items.some(({ repo }) => isBridgeReviewRepo(repo)) && isWindowInactive()
    ? items.filter(({ repo }) => !isBridgeReviewRepo(repo))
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
    scheduler.update(focused ? latest : latest.filter((target) => !target.bridge))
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

/** Re-reports on window active changes, subscribing only when a visible row is a bridge row. */
export function followActiveForBridgeRows(
  rows: readonly { repo: BridgeRepoInput }[],
  onChange: () => void
): () => void {
  return rows.some(({ repo }) => isBridgeReviewRepo(repo))
    ? onWindowActiveChange(onChange)
    : () => {}
}

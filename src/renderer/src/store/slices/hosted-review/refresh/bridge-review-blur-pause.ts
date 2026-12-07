import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  isLocalExecutionHost
} from '../../../../../../shared/execution-host/execution-host'
import type { VisibleHostedReviewRefreshTarget } from './visible-hosted-review-refresh-scheduler'

// Why: each legacy-bridge wsl.exe leaks a wslhost.exe (#53572), so its polls pause on blur; delete with the bridge.
export function isBridgeReviewRepo(repo: {
  path: string
  connectionId?: string | null
  executionHostId?: string | null
}): boolean {
  return isLocalExecutionHost(getRepoExecutionHostId(repo)) && isWslUncPath(repo.path)
}

/** Drops bridge targets while unfocused. On refocus the scheduler re-adds them, and reads each
 *  one once only if its data is older than its interval, at most three at a time. */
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

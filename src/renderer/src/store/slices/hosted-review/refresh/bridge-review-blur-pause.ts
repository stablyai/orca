import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  isLocalExecutionHost
} from '../../../../../../shared/execution-host/execution-host'
import type { VisibleHostedReviewRefreshTarget } from './visible-hosted-review-refresh-scheduler'

// Why: each legacy-bridge wsl.exe leaks a wslhost.exe (#53572), so its polls pause on blur; delete with the bridge.
export function isBridgeReviewRepo(
  repo:
    | { path: string; connectionId?: string | null; executionHostId?: string | null }
    | null
    | undefined
): boolean {
  return !!repo && isLocalExecutionHost(getRepoExecutionHostId(repo)) && isWslUncPath(repo.path)
}

/** Marks a refresh target built for `repo` as a bridge target (kept here so builders stay small). */
export function withBridgeFlag(
  repo: Parameters<typeof isBridgeReviewRepo>[0],
  target: VisibleHostedReviewRefreshTarget
): VisibleHostedReviewRefreshTarget {
  target.bridge = isBridgeReviewRepo(repo)
  return target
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

/** Webview focus moves may fire no embedder focus/blur, so also re-check on focusin and visibility. */
export function trackWindowFocus(setFocused: (focused: boolean) => void): () => void {
  const check = (): void => setFocused(document.hasFocus())
  check()
  window.addEventListener('focus', check)
  window.addEventListener('blur', check)
  document.addEventListener('focusin', check)
  document.addEventListener('visibilitychange', check)
  return () => {
    window.removeEventListener('focus', check)
    window.removeEventListener('blur', check)
    document.removeEventListener('focusin', check)
    document.removeEventListener('visibilitychange', check)
  }
}

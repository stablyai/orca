import { wslDistroStoppedMessage } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { ReviewStartPointFailure } from '../../../../shared/worktree/hosted-review/review-start-point-failure-copy'
import {
  guardWslUncPathAccess,
  WslBridgeOfflineError,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../../wsl/filesystem/wsl-unc-access-gate'

/**
 * Resolves a PR start point unless its repo's WSL distro is stopped (E9): a background push-target
 * ensure gets a start-point failure instead of starting it. `wakeWslDistro` marks the user creating
 * or launching from the PR, which may start it.
 */
export async function resolvePrStartPointUnlessWslStopped<T>(
  repo: { path: string; wslDistro?: string },
  options: { wakeWslDistro?: boolean },
  resolve: () => Promise<T>
): Promise<T | ReviewStartPointFailure> {
  try {
    return await guardWslUncPathAccess(repo.path, resolve, {
      wake: options.wakeWslDistro === true,
      wslDistro: repo.wslDistro
    })
  } catch (error) {
    if (error instanceof WslDistroStoppedError) {
      // Uncoded: the English text is the refusal contract, and the push-target ensure only logs it.
      return { error: wslDistroStoppedMessage(error.distro, false) }
    }
    // Offline (slice 10) keeps its own coded text: no "start it" for a distro nothing waits on.
    if (error instanceof WslDistroUnverifiableError || error instanceof WslBridgeOfflineError) {
      return { error: error.message }
    }
    throw error
  }
}

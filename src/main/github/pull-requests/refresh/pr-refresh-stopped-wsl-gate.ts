import { foregroundAgeMs, isBackground } from './pr-refresh-candidate-policy'
import type { PRRefreshQueue, PRRefreshQueueEntry } from './pr-refresh-queue'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'

/**
 * E9: gh/Git in a stopped distro's repo boots it, so a background read there is skipped. The skip
 * holds background reads off for the row's foreground age: a skipped row never gains data, so
 * otherwise every window refocus re-exposes it as due now and asks wsl.exe again.
 */
export async function skipForStoppedWslDistro(
  queue: PRRefreshQueue,
  entry: PRRefreshQueueEntry
): Promise<boolean> {
  const { repoPath, localGitOptions } = entry.candidate
  if (
    !isBackground(entry.reason) ||
    !wslDistroForPath(repoPath, localGitOptions?.wslDistro) ||
    !(await blockedWslDistroForPath(repoPath, localGitOptions?.wslDistro))
  ) {
    return false
  }
  queue.protectBackgroundUntil(entry.key, Date.now() + foregroundAgeMs(entry.candidate))
  return true
}

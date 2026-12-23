/**
 * Whether a distro still runs after a wsl.exe of a background sequence died unasked, without a
 * wsl.exe that could boot it: `wsl --terminate` kills those first, and its stop note can land after
 * the caller's next spawn.
 */
import {
  readWslDistroRunningState,
  WSL_STOP_CONFIRM_MS,
  type WslDistroRunningState
} from '../discovery/wsl-background-distro-gate'
import { sleepUntilPerformanceTime } from '../discovery/wsl-distro-stop-window'

/**
 * WSL lists a distro until its terminate is done, so a list naming it proves it runs only when it
 * began WSL_STOP_CONFIRM_MS after the death. A list that no longer names it answers sooner.
 * `retryUnverifiable`: re-read once past the list's failure backoff (a death's first confirm only).
 */
export async function confirmWslDistroRunsPastDeath(
  distro: string,
  diedAt: number,
  { retryUnverifiable }: { retryUnverifiable: boolean }
): Promise<WslDistroRunningState> {
  const first = await readWslDistroRunningState(distro, { startedAfter: diedAt, retryUnverifiable })
  if (first !== 'running') {
    return first
  }
  const confirmAt = diedAt + WSL_STOP_CONFIRM_MS
  await sleepUntilPerformanceTime(confirmAt)
  return readWslDistroRunningState(distro, { startedAfter: confirmAt, retryUnverifiable })
}

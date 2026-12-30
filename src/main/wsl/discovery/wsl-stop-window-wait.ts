// Its own module: the stop window is also bundled into workers with a size limit.
import {
  sleepUntilPerformanceTime,
  WSL_STOP_CONFIRM_MAX_WAIT_MS,
  wslRunningProofFloor
} from './wsl-distro-stop-window'

/**
 * Sleeps past any possible stop's windows, for at most WSL_STOP_CONFIRM_MAX_WAIT_MS however many
 * stops come: a dial after it waits for one running list only. Reads and starts nothing.
 */
export async function waitOutWslStopWindow(distro: string): Promise<void> {
  const waitUntil = performance.now() + WSL_STOP_CONFIRM_MAX_WAIT_MS
  for (;;) {
    const floor = Math.min(wslRunningProofFloor(distro), waitUntil)
    if (floor <= performance.now()) {
      return
    }
    await sleepUntilPerformanceTime(floor)
  }
}

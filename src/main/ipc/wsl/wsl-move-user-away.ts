/**
 * Whether the user is away from Orca, for Stage 2's automatic move: it sleeps their terminals, so
 * it starts only after a while with no input anywhere on the computer, or with Orca's window
 * minimized, hidden or gone. A visible window with recent input means they are there.
 */
import { powerMonitor } from 'electron'
import { getTrustedUIRendererWindow } from '../ui'

export const WSL_MOVE_AUTO_IDLE_SECONDS = 10 * 60

type AwayWindow = {
  isDestroyed: () => boolean
  isMinimized: () => boolean
  isVisible: () => boolean
}

/** An idle time the OS can't give reads as none: never a reason to sleep the user's terminals. */
function idleSecondsOr0(readIdleSeconds: () => number): number {
  try {
    const seconds = readIdleSeconds()
    return Number.isFinite(seconds) ? seconds : 0
  } catch {
    return 0
  }
}

export function wslMoveUserAwayFrom(
  readIdleSeconds: () => number,
  window: AwayWindow | null
): boolean {
  if (idleSecondsOr0(readIdleSeconds) >= WSL_MOVE_AUTO_IDLE_SECONDS) {
    return true
  }
  return !window || window.isDestroyed() || window.isMinimized() || !window.isVisible()
}

/** One OS call for the idle time; no subprocess. */
export function isWslMoveUserAway(): boolean {
  return wslMoveUserAwayFrom(() => powerMonitor.getSystemIdleTime(), getTrustedUIRendererWindow())
}

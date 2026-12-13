/**
 * Whether the user is away from Orca, for Stage 2's automatic move: it sleeps their terminals, so
 * it starts only after a while with no input anywhere on the computer, or with Orca's window
 * minimized or hidden. A focused or visible window with recent input means they are there.
 */
import { powerMonitor } from 'electron'
import { getTrustedUIRendererWindow } from '../ui'

export const WSL_MOVE_AUTO_IDLE_SECONDS = 10 * 60

type AwayWindow = {
  isDestroyed: () => boolean
  isMinimized: () => boolean
  isVisible: () => boolean
}

export function wslMoveUserAwayFrom(idleSeconds: number, window: AwayWindow | null): boolean {
  if (idleSeconds >= WSL_MOVE_AUTO_IDLE_SECONDS) {
    return true
  }
  return !window || window.isDestroyed() || window.isMinimized() || !window.isVisible()
}

/** One OS call for the idle time; no subprocess. */
export function isWslMoveUserAway(): boolean {
  return wslMoveUserAwayFrom(powerMonitor.getSystemIdleTime(), getTrustedUIRendererWindow())
}

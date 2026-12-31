/**
 * Whether the user is away from Orca, for Stage 2's automatic move: it sleeps their terminals, so
 * it starts only after a while with no input anywhere on the computer, or with Orca's window
 * minimized, hidden or gone. A visible window with recent input means they are there.
 */
import { powerMonitor } from 'electron'
import type { WslMovePresence } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import { fullAppWindows } from '../../window/app-window-registry'

export const WSL_MOVE_AUTO_IDLE_SECONDS = 10 * 60
/** Right after the computer wakes, its idle time may still count the sleep: not trusted yet. */
export const WSL_MOVE_RESUME_GRACE_MS = 2 * 60_000

type AwayWindow = {
  isDestroyed: () => boolean
  isMinimized: () => boolean
  isVisible: () => boolean
}

/** Null when the OS can't give it: never a reason to sleep the user's terminals. */
function idleSeconds(readIdleSeconds: () => number): number | null {
  try {
    const seconds = readIdleSeconds()
    return Number.isFinite(seconds) ? seconds : null
  } catch {
    return null
  }
}

export function wslMovePresenceFrom(
  readIdleSeconds: () => number,
  window: AwayWindow | null,
  /** Ms since the computer last woke; null when it hasn't since Orca started watching. */
  sinceResumeMs: number | null
): WslMovePresence {
  // Before the window: WSL may not answer yet either, whether Orca's window shows or not.
  if (sinceResumeMs !== null && sinceResumeMs < WSL_MOVE_RESUME_GRACE_MS) {
    return 'resumed'
  }
  const idle = idleSeconds(readIdleSeconds)
  if (idle !== null && idle >= WSL_MOVE_AUTO_IDLE_SECONDS) {
    return 'away'
  }
  if (!window || window.isDestroyed() || window.isMinimized() || !window.isVisible()) {
    return 'away'
  }
  return idle === null ? 'idle-unreadable' : 'active'
}

let resumedAt: number | null = null
let watchingResume = false

/** One OS call for the idle time; no subprocess. */
export function wslMoveUserPresence(): WslMovePresence {
  if (!watchingResume) {
    watchingResume = true
    powerMonitor.on('resume', () => {
      resumedAt = Date.now()
    })
  }
  const visibleWindow =
    fullAppWindows().find(
      (entry) =>
        !entry.window.isDestroyed() && !entry.window.isMinimized() && entry.window.isVisible()
    )?.window ?? null
  return wslMovePresenceFrom(
    () => powerMonitor.getSystemIdleTime(),
    visibleWindow,
    resumedAt === null ? null : Date.now() - resumedAt
  )
}

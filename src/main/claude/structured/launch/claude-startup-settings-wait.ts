import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeRunsOwnSettings } from '../permissions/claude-own-starting-mode'

const CLAUDE_STARTUP_SETTINGS_WAIT_MS = 5_000

/** A Full access chat's first send waits briefly for the startup settings read that says
 *  whether Claude allows it, so one write usually settles the mode. An own-settings chat's
 *  waits for the same read to say whether a setting names its starting mode. */
export async function waitForClaudeStartupSettings(
  session: ClaudeSession,
  signal: AbortSignal | undefined
): Promise<void> {
  const fullAccess =
    session.launchIntent?.permissionMode === 'bypassPermissions' &&
    session.bypassDisabled === undefined &&
    !session.firstRootInit
  const own = claudeRunsOwnSettings(session) && session.ownStartsInAuto === undefined
  if ((fullAccess || own) && session.startupSettings) {
    await waitForPromiseWithSignal(
      Promise.race([
        session.startupSettings,
        delay(CLAUDE_STARTUP_SETTINGS_WAIT_MS, undefined, { ref: false, signal })
      ]),
      signal
    )
  }
  if (own) {
    // One start per process: a read that settles after this send changes nothing.
    session.ownStartsInAuto ??= false
  }
}

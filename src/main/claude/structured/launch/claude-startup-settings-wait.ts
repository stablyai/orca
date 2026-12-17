import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  claudeOwnSettingsStartInAuto,
  claudeRunsOwnSettings
} from '../permissions/claude-own-starting-mode'

const CLAUDE_STARTUP_SETTINGS_WAIT_MS = 5_000

export function createClaudeOwnStartSettingsRetry(
  session: ClaudeSession,
  readSettings: () => Promise<unknown>,
  isCurrent: () => boolean
): () => Promise<void> {
  return () => {
    if (session.retryingOwnStartSettings) {
      return session.retryingOwnStartSettings
    }
    let retry: Promise<void>
    retry = readSettings()
      .then((settings) => {
        if (!isCurrent()) {
          return
        }
        const eligible = claudeOwnSettingsStartInAuto(session, settings)
        if (eligible !== undefined) {
          session.ownStartsInAuto ??= eligible
        }
      })
      .catch(() => {})
      .finally(() => {
        if (session.retryingOwnStartSettings === retry) {
          session.retryingOwnStartSettings = undefined
        }
      })
    session.retryingOwnStartSettings = retry
    return retry
  }
}

export function startClaudeStartupSettings(
  session: ClaudeSession,
  readSettings: () => Promise<unknown>,
  isCurrent: () => boolean,
  settle: () => Promise<void>
): void {
  session.retryOwnStartSettings = createClaudeOwnStartSettingsRetry(
    session,
    readSettings,
    isCurrent
  )
  session.startupSettings = settle()
    .catch(() => {})
    .finally(() => {
      session.startupSettingsSettled = true
    })
}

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
  const retryOwnStartSettings = own && session.startupSettingsSettled === true
  if ((fullAccess || own) && session.startupSettings) {
    await waitForPromiseWithSignal(
      Promise.race([
        session.startupSettings,
        delay(CLAUDE_STARTUP_SETTINGS_WAIT_MS, undefined, { ref: false, signal })
      ]),
      signal
    )
  }
  if (retryOwnStartSettings && session.ownStartsInAuto === undefined) {
    // An unreadable startup answer is not evidence that Claude named a mode. Retry on a later
    // input so a transient get_settings failure does not pin this process to Manual.
    await waitForPromiseWithSignal(
      Promise.race([
        session.retryOwnStartSettings?.() ?? Promise.resolve(),
        delay(CLAUDE_STARTUP_SETTINGS_WAIT_MS, undefined, { ref: false })
      ]),
      signal
    )
  }
}

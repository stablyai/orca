import type { ClaudeProfileSettingsSessionHandle } from '../setup/claude-profile-setup-worker'

// A session that reports nothing for this long is stopped; its writer turn ends only at exit.
const STALL_MS = 60_000

/** Main's record of the one running settings worker session. */
export type ClaudeProfileSettingsSessionState = {
  handle: ClaudeProfileSettingsSessionHandle
  closing: boolean
  /** The last request sent to this session; 0 before the first. */
  lastSent: number
  /** Removals waiting for the worker to confirm it stopped touching an account. */
  drops: Map<string, (() => void)[]>
  stall?: ReturnType<typeof setTimeout>
}

/** Asks the session to finish its current account and exit. */
export function closeClaudeProfileSettingsSession(
  session: ClaudeProfileSettingsSessionState | null
): void {
  if (session && !session.closing) {
    session.closing = true
    session.handle.post({ type: 'close' })
  }
}

/** Restarts the deadline by which the session must report progress or be stopped. */
export function armClaudeProfileSettingsSessionStall(
  session: ClaudeProfileSettingsSessionState,
  stallMs = STALL_MS
): void {
  clearTimeout(session.stall)
  session.stall = setTimeout(() => {
    console.warn('[claude-profile] Account settings sync stalled; stopping its worker')
    // New requests wait for the next session instead of going to this one.
    session.closing = true
    session.handle.terminate()
  }, stallMs)
  session.stall.unref?.()
}

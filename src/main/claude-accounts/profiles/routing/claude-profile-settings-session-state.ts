import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSettingsSessionHandle } from '../setup/claude-profile-setup-worker'
import { claudeAccountSettingsWriterWaiting } from './claude-account-settings-writes'

// A session that reports nothing for this long is stopped; its writer turn ends only at exit.
const STALL_MS = 60_000
// A session hands the writer turn over after holding it this long while another writer waits.
const YIELD_MS = 1_000

/** Main's record of the one running settings worker session. */
export type ClaudeProfileSettingsSessionState = {
  handle: ClaudeProfileSettingsSessionHandle
  closing: boolean
  /** The last request sent to this session; 0 before the first. */
  lastSent: number
  /** Removals waiting for the worker to confirm it stopped touching an account. */
  drops: Map<string, (() => void)[]>
  stall?: ReturnType<typeof setTimeout>
  openedAt: number
  /** One summary per account: newest request plus the newest unanswered launch, if any. */
  unanswered: Map<
    string,
    { profile: ClaudeProfileDescriptor; latestSeq: number; launchSeq: number | undefined }
  >
  /** Closed to hand the writer turn to a waiting writer. */
  yielded: boolean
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

/** After each account: closes a session that has held the turn past the bound while a writer waits. */
export function yieldClaudeProfileSettingsTurnIfWaited(
  session: ClaudeProfileSettingsSessionState,
  yieldMs = YIELD_MS
): void {
  if (
    !session.closing &&
    claudeAccountSettingsWriterWaiting() &&
    Date.now() - session.openedAt >= yieldMs
  ) {
    session.yielded = true
    closeClaudeProfileSettingsSession(session)
  }
}

export function noteClaudeProfileSettingsAnswered(
  session: ClaudeProfileSettingsSessionState,
  accountId: string,
  seq: number
): void {
  const unanswered = session.unanswered.get(accountId)
  if (!unanswered) {
    return
  }
  if (unanswered.latestSeq <= seq) {
    session.unanswered.delete(accountId)
    return
  }
  if ((unanswered.launchSeq ?? Infinity) <= seq) {
    unanswered.launchSeq = undefined
  }
}

/** After a hand-over exits: its unanswered requests go back to `outgoing` for the next session. */
export function requeueYieldedClaudeProfileSettings(
  session: ClaudeProfileSettingsSessionState,
  outgoing: Map<string, { profile: ClaudeProfileDescriptor; priority: boolean }>,
  skip: (accountId: string) => boolean
): void {
  if (!session.yielded) {
    return
  }
  // The old session's unfinished suffix goes first; a save during closing starts after it.
  const next = new Map<string, { profile: ClaudeProfileDescriptor; priority: boolean }>()
  for (const [id, entry] of session.unanswered) {
    if (!skip(id)) {
      const queued = outgoing.get(id)?.priority === true
      next.set(id, { profile: entry.profile, priority: entry.launchSeq !== undefined || queued })
    }
  }
  for (const [id, entry] of outgoing) {
    if (!skip(id)) {
      const requeued = next.get(id)
      next.set(id, {
        profile: entry.profile,
        priority: entry.priority || requeued?.priority === true
      })
    }
  }
  outgoing.clear()
  next.forEach((entry, id) => outgoing.set(id, entry))
}

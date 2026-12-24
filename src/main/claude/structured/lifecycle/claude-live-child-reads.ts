import type { ClaudeSession, ClaudeSessionExit } from '../claude-structured-session-state'
export { claudeDeliverNowOf } from '../turns/claude-structured-send-now'
import { claudeHeldSends } from '../turns/claude-command-lifecycle'

/** Sends the live or just-exited child left unanswered; once its exit settled, none. */
export function claudeHeldSendsOf(
  sessions: ReadonlyMap<string, ClaudeSession>,
  exits: ReadonlyMap<string, ClaudeSessionExit>,
  settledExitErrors: ReadonlyMap<string, Error>
) {
  return (sessionId: string): ReadonlySet<string> | undefined => {
    const session = sessions.get(sessionId) ?? exits.get(sessionId)?.session
    const held = session && claudeHeldSends(session)
    return held ?? (settledExitErrors.has(sessionId) ? new Set() : undefined)
  }
}

/** Whether this acquisition's root process is proven alive, for lease renewal. */
export function claudeHoldsLiveProviderProcess(sessions: ReadonlyMap<string, ClaudeSession>) {
  return (sessionId: string, acquisitionGeneration: string): boolean => {
    const session = sessions.get(sessionId)
    return (
      session?.acquisitionGeneration === acquisitionGeneration &&
      session.connection.pid !== undefined &&
      session.connection.exitVerdict.root === 'live'
    )
  }
}

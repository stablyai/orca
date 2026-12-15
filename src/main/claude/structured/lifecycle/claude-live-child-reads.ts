import type { AgentSessionContextReportResult } from '../../../../shared/agent-session/conversation-context/agent-session-context-details'
import { claudeContextDetailsFromControl } from '../../context-usage/claude-context-details'
import type { ClaudeSession, ClaudeSessionExit } from '../claude-structured-session-state'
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

// A user is waiting on this read, and a busy CLI answers between steps.
const CONTEXT_REPORT_TIMEOUT_MS = 15_000

/** The running agent's own breakdown of its context; never starts one or calls the model. */
export function claudeContextReportRead(sessions: ReadonlyMap<string, ClaudeSession>) {
  return async (sessionId: string): Promise<AgentSessionContextReportResult> => {
    const connection = sessions.get(sessionId)?.connection
    if (!connection || connection.closed) {
      return { status: 'not-running' }
    }
    try {
      const answer = await connection.getContextUsage({ timeoutMs: CONTEXT_REPORT_TIMEOUT_MS })
      const details = claudeContextDetailsFromControl(answer, Date.now())
      return details ? { status: 'ok', details } : { status: 'failed' }
    } catch {
      return { status: connection.closed ? 'not-running' : 'failed' }
    }
  }
}

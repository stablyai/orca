import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeSession } from '../claude-structured-session-state'
import { journalClaudeSessionPermissionNotice } from './claude-full-access-refusal-notice'
import { revokeClaudePermissionDispatch } from './claude-permission-dispatch-authority'

/** The hold's first release edge ends it, even when no warning is due now. A child that ended or
 *  was handed off drops it unposted; a temporary host cut owes it to that cut's lift. */
export function releaseClaudeOpeningNotice(
  session: ClaudeSession,
  scope?: AgentJournalTurnScope
): void {
  const hold = session.openingNotice
  if (
    !hold ||
    hold.fence !== session.fence ||
    hold.acquisitionGeneration !== session.acquisitionGeneration
  ) {
    return
  }
  if (
    session.permissionDispatchRevoked === true ||
    session.connection.closed ||
    session.connection.handedOff === true
  ) {
    session.openingNotice = undefined
    return
  }
  if ((session.permissionDispatchCuts ?? 0) > 0) {
    hold.owed = true
    return
  }
  session.openingNotice = undefined
  journalClaudeSessionPermissionNotice(session, hold.scope ?? scope)
}

/** The host settled this exact child's opening send unsent; another send's settlement is no proof. */
export function releaseClaudeOpeningNoticeUnsent(
  sessions: ReadonlyMap<string, ClaudeSession>
): NonNullable<StructuredAgentSessionAdapter['releaseOpeningNotice']> {
  return (sessionId, fence, acquisitionGeneration, clientMessageId) => {
    const session = sessions.get(sessionId)
    if (
      session?.fence === fence &&
      session.acquisitionGeneration === acquisitionGeneration &&
      session.openingNotice?.startedFor === clientMessageId
    ) {
      releaseClaudeOpeningNotice(session, AGENT_JOURNAL_THREAD_SCOPE)
    }
  }
}

/** The host's cut edge; a release owed under a temporary cut reruns once when the last cut lifts. */
export function cutClaudePermissionDispatch(
  sessions: ReadonlyMap<string, ClaudeSession>
): NonNullable<StructuredAgentSessionAdapter['setPermissionDispatchRevoked']> {
  const revoke = revokeClaudePermissionDispatch(sessions)
  return (sessionId, fence, acquisitionGeneration, revoked) => {
    revoke(sessionId, fence, acquisitionGeneration, revoked)
    const session = sessions.get(sessionId)
    if (
      !revoked &&
      session?.openingNotice?.owed &&
      session.fence === fence &&
      session.acquisitionGeneration === acquisitionGeneration &&
      (session.permissionDispatchCuts ?? 0) === 0
    ) {
      releaseClaudeOpeningNotice(session, AGENT_JOURNAL_THREAD_SCOPE)
    }
  }
}

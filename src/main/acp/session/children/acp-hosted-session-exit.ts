import type { AcpStructuredChildren } from './acp-structured-child-lifecycle'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { closeAcpCompactingJournal, closeAcpSessionJournal } from '../acp-session-ending'
import type { AcpStructuredSession } from '../acp-structured-session-contract'
import { acpAgentName } from '../acp-structured-agent-definitions'
import { isAcpReadySession, type AcpStructuredChild } from './acp-structured-child'

/** The reply is cut off at its process's exit, but a run ends only once nothing of it runs: when the
 *  agent keeps sessions outside that process, once this one's host has ended too. */
export function endExitedAcpRun(
  children: Pick<AcpStructuredChildren, 'finish' | 'stop'>,
  session: AcpStructuredChild,
  observedAt: number
): void {
  if (session.ended || !session.connection.leavesSession) {
    children.finish(session, observedAt)
    return
  }
  if (!isAcpReadySession(session)) {
    // The handshake may have opened a session host before lane and turns exist. End it before
    // publishing the child as ended; retain ownership when that cannot be proven.
    if (session.exitObservedAt !== null) {
      return
    }
    session.exitObservedAt = observedAt
    void children.stop(session.sessionId, false).catch(() => false)
    return
  }
  if (session.exitObservedAt !== null) {
    return
  }
  session.exitObservedAt = observedAt
  session.events?.observeExit?.(session.turns.heldSends, observedAt)
  const reason = `${session.spec.agent} ACP agent exited`
  if (session.turns.pendingCompaction()) {
    closeAcpCompactingJournal(session, true, observedAt)
  } else {
    session.prompts.clear()
    session.turns.end(reason)
    if (session.lane.openTurnId !== null) {
      session.lane.apply([{ type: 'turn.end', at: observedAt, state: 'interrupted' }])
    }
  }
  void children
    .stop(session.sessionId, false)
    .catch(() => false)
    .then((ended) => {
      if (!ended && !session.ended && session.journalClosed === null) {
        reportHostLeftRunning(session)
        closeAcpSessionJournal(session, reason, new Error(reason))
      }
    })
}

function reportHostLeftRunning({ lane, acquisitionGeneration, spec }: AcpStructuredSession): void {
  lane.apply([
    {
      type: 'item.update',
      item: `session-host-left-running:${acquisitionGeneration}`,
      body: {
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(agentSessionFailureFact('previousExitUnverifiable'), {
          surface: 'row',
          agentName: acpAgentName(spec.agent)
        })
      },
      join: { thread: lane.translator.providerSessionId, scope: AGENT_JOURNAL_THREAD_SCOPE }
    }
  ])
}

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'

/** Returns a person's message when the restart it caused opened a blank session in place of one that
 *  had exchanged turns: only they can decide to go on without it. Antigravity hands its history over
 *  instead (`restore-failed-catch-up`), and the mail lane would only resend agent mail. */
export async function assertRestartKeptConversation(
  reason: string,
  next: Pick<AgentJournalSubmission, 'source'>,
  record: Pick<AgentSessionRecord, 'providerHandleChain'> | null,
  { journal, child }: Pick<StructuredAgentSessionHostSession, 'journal' | 'child'>
): Promise<void> {
  const [lost, head] = record?.providerHandleChain.slice(-2) ?? []
  if (
    reason === 'replaced' &&
    next.source?.kind === 'user' &&
    lost &&
    head?.mintedAtFence === child?.fence &&
    head?.replaces?.reason === 'restore-failed' &&
    (await journal.reads.hasProviderTurn(lost.handle.nativeId))
  ) {
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    })
  }
}

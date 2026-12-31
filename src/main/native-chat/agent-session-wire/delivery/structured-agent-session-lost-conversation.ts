import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { markStructuredQueueReopen } from './structured-agent-session-queued-pause'
import { queuedByPersonInOrca } from '../../agent-session-journal/queued-messages/queued-message-table'

type SentBy = Pick<AgentJournalSubmission, 'source' | 'origin' | 'queuedMessageId'>

/** Returns a person's message when the restart it caused opened a blank session in place of one that
 *  had exchanged turns, and holds their queued cards: only they can decide to go on without it.
 *  Antigravity hands its history over instead (`restore-failed-catch-up`), and the mail lane would
 *  only resend agent mail. */
export async function assertRestartKeptConversation(
  reason: string,
  next: SentBy,
  sessionId: string,
  { journal, child }: Pick<StructuredAgentSessionHostSession, 'journal' | 'child'>,
  { record, logger }: Pick<StructuredAgentSessionDeliveryLoopDeps, 'record' | 'logger'>
): Promise<void> {
  const [lost, head] = record(sessionId)?.providerHandleChain.slice(-2) ?? []
  if (
    (reason === 'replaced' || reason === 'permission' || reason === 'auto') &&
    lost &&
    child &&
    head?.mintedAtFence === child.fence &&
    head?.replaces?.reason === 'restore-failed'
  ) {
    // A room offers no Resume, so its members' queued posts are never held.
    const offersResume = !isBotGroupMemberSession(sessionId)
    if (
      !(await sentByPerson(next, journal, offersResume)) ||
      !(await journal.reads.hasProviderTurn(lost.handle.nativeId, lost.mintedAtFence))
    ) {
      return
    }
    if (offersResume) {
      await markStructuredQueueReopen(sessionId, journal, child.fence, logger, 'lost-conversation')
    }
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    })
  }
}

/** A queued card's own send names no source, so the card says whether a person waits on it. */
async function sentByPerson(
  { source, origin, queuedMessageId }: SentBy,
  journal: StructuredAgentSessionHostSession['journal'],
  offersResume: boolean
): Promise<boolean> {
  if (source) {
    return source.kind === 'user'
  }
  if (origin === 'client') {
    return true
  }
  const card =
    offersResume && queuedMessageId ? await journal.queuedMessages.get(queuedMessageId) : null
  return card !== null && queuedByPersonInOrca(card)
}

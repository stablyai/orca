// One message's agent replacements: a launch that never fits would replace the agent for the same
// reason until something else gave up, so past a few in a row the message fails instead.
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'

/** Replacements in a row, for one message and one reason, before the message fails. */
export const MAX_CHILD_REPLACEMENTS_PER_MESSAGE = 3

type Streak = { clientMessageId: string; reason: string; count: number }

export class StructuredAgentSessionChildReplacements {
  /** Held by the open session, so it lasts exactly as long as the chat's delivery can. */
  private readonly streaks = new WeakMap<StructuredAgentSessionHostSession, Streak>()

  constructor(
    private readonly deps: () => Pick<
      StructuredAgentSessionDeliveryLoopDeps,
      'retireOutgrownChild' | 'logger'
    >
  ) {}

  /** Retires the chat's outgrown agent before `next`; a failure for `next` once the same reason
   *  replaced its agent too many times in a row. A different reason (a sign-in, then an account,
   *  then a permission change) is progress and starts a new count. */
  async retire(
    session: StructuredAgentSessionHostSession,
    sessionId: string,
    next: AgentJournalSubmission
  ) {
    const { clientMessageId } = next
    const reason = await this.deps().retireOutgrownChild(sessionId, undefined, next)
    if (!reason) {
      return null
    }
    const last = this.streaks.get(session)
    const count =
      last?.clientMessageId === clientMessageId && last.reason === reason ? last.count + 1 : 1
    if (count <= MAX_CHILD_REPLACEMENTS_PER_MESSAGE) {
      this.streaks.set(session, { clientMessageId, reason, count })
      return null
    }
    this.streaks.delete(session)
    this.deps().logger.warn('a message kept needing a new agent; it failed instead', {
      scope: 'child-replacements-spent',
      sessionId,
      reason,
      count
    })
    return {
      startKey: clientMessageId,
      cause: { failure: agentSessionFailureFact('restartFailed', { neverReachedAgent: true }) }
    }
  }
}

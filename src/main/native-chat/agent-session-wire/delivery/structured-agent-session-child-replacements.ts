// One message's agent replacements: a replacement that still doesn't fit would restart the agent
// until something else gave up, so past a few the message fails instead.
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'

/** Agents one message may replace before it fails. */
export const MAX_CHILD_REPLACEMENTS_PER_MESSAGE = 3

export class StructuredAgentSessionChildReplacements {
  private readonly used = new BoundedMap<string, number>({ maxEntries: 512 })

  constructor(
    private readonly deps: () => Pick<
      StructuredAgentSessionDeliveryLoopDeps,
      'retireOutgrownChild' | 'logger'
    >
  ) {}

  /** Retires the chat's outgrown agent before `next`; a failure for `next` once it replaced too many. */
  async retire(
    session: StructuredAgentSessionHostSession,
    sessionId: string,
    next: AgentJournalSubmission
  ) {
    const { clientMessageId } = next
    const before = session.child
    await this.deps().retireOutgrownChild(sessionId, undefined, next)
    if (!before || (session.child === before && !before.close)) {
      return null
    }
    const key = `${sessionId}\n${clientMessageId}`
    const used = (this.used.get(key) ?? 0) + 1
    this.used.set(key, used)
    if (used <= MAX_CHILD_REPLACEMENTS_PER_MESSAGE) {
      return null
    }
    this.used.delete(key)
    this.deps().logger.warn('a message kept needing a new agent; it failed instead', {
      scope: 'child-replacements-spent',
      sessionId,
      used
    })
    return {
      startKey: clientMessageId,
      cause: { failure: agentSessionFailureFact('restartFailed', { neverReachedAgent: true }) }
    }
  }
}

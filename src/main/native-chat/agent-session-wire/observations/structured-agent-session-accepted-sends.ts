import type { AgentChildWorkTurnStartedEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { StructuredAgentSessionJournalProjection } from './structured-agent-session-turn-end-policy'

/** Each open chat's latest accepted send, and the conversation it belongs to. */
export class StructuredAgentSessionAcceptedSends {
  private readonly sends = new Map<string, { key: string; conversation: string; at?: number }>()

  /** The evidence that retires finished work, once a send or a new conversation replaces it. */
  observe(
    sessionId: string,
    projection: Pick<
      StructuredAgentSessionJournalProjection,
      'acceptedSendKey' | 'epoch' | 'contextId'
    >,
    now: () => number
  ): AgentChildWorkTurnStartedEvidence | null {
    const previous = this.sends.get(sessionId)
    const key = projection.acceptedSendKey
    const conversation = JSON.stringify([projection.epoch, projection.contextId])
    if (!previous) {
      this.sends.set(sessionId, { key, conversation })
      return null
    }
    const newConversation = conversation !== previous.conversation
    if (key === previous.key && !newConversation) {
      return null
    }
    const at = now()
    this.sends.set(sessionId, { key, conversation, at })
    return { type: 'turn-started', observedAt: at, ...(newConversation ? { newConversation } : {}) }
  }

  /** Unknown until a send is accepted after the chat opened here. */
  lastAt = (sessionId: string): number | undefined => this.sends.get(sessionId)?.at

  forget(sessionId: string): void {
    this.sends.delete(sessionId)
  }
}

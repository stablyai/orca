import { isAgentSessionReplyBoundaryFrame } from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../shared/agent-session/journal/agent-session-turn-notice'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'

type TurnObservation = {
  reasoning: boolean
  output: boolean
}

export function acpEmptyReasoningTurnNoticeText(agentName?: string): string {
  return `${agentName ?? 'The agent'} finished reasoning without returning a visible reply. Ask it to respond directly or send your request again.`
}

/** Tracks whether a prompted ACP turn produced reasoning without any visible reply or tool work. */
export class AcpEmptyReasoningTurn {
  private readonly turns = new Map<string, TurnObservation>()

  observeEvents<T extends readonly ProviderTimelineEvent[]>(
    turn: string | undefined,
    events: T
  ): T {
    if (turn === undefined || events.length === 0) {
      return events
    }
    let state = this.turns.get(turn)
    const ensure = (): TurnObservation => {
      if (!state) {
        state = { reasoning: false, output: false }
        this.turns.set(turn, state)
      }
      return state
    }
    for (const event of events) {
      switch (event.type) {
        case 'text.delta':
          if (event.text.trim().length > 0) {
            if (event.channel === 'reasoning') {
              ensure().reasoning = true
            } else {
              ensure().output = true
            }
          }
          break
        case 'item.open':
        case 'item.update':
          if (event.body.kind === 'status') {
            if (
              event.body.failure?.kind !== 'providerRetrying' &&
              !isAgentSessionReplyBoundaryFrame(event.body.providerFrame)
            ) {
              ensure().output = true
            }
          } else if (event.body.kind !== 'message' || event.body.role === 'assistant') {
            ensure().output = true
          }
          break
        case 'provider.frame':
          if (event.frameKind === 'agent_thought_chunk') {
            ensure().reasoning = true
          } else if (
            event.frameKind === 'agent_message_chunk' ||
            event.frameKind === 'plan_update' ||
            event.frameKind === 'plan_removed'
          ) {
            ensure().output = true
          }
          break
        case 'request.open':
          ensure().output = true
          break
        case 'activity':
        case 'context.usage':
        case 'input.accepted':
        case 'item.close':
        case 'request.subject':
        case 'request.withdrawn':
        case 'session.ended':
        case 'text.close':
        case 'turn.end':
        case 'turn.open':
          break
      }
    }
    return events
  }

  observeTracked<T extends { events: readonly ProviderTimelineEvent[] }>(
    turn: string | undefined,
    tracked: T
  ): T {
    this.observeEvents(turn, tracked.events)
    return tracked
  }

  notice(turn: string, sessionId: string, agentName?: string): ProviderTimelineEvent[] {
    const state = this.turns.get(turn)
    if (!state?.reasoning || state.output) {
      return []
    }
    return [
      {
        type: 'item.update',
        item: `empty-reply:${turn}`,
        body: {
          kind: 'status',
          tone: 'warning',
          presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
          text: acpEmptyReasoningTurnNoticeText(agentName)
        },
        join: { thread: sessionId, turn }
      }
    ]
  }

  clearTurn(turn: string): void {
    this.turns.delete(turn)
  }

  clear(): void {
    this.turns.clear()
  }
}

// Detect in-turn wakeups after a visible reply for ACP dialects where `usage_update` closes each
// model step before its requested tool calls run (agy acp).

import { AGENT_SESSION_REPLY_BOUNDARY_PRESENTATION } from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpTurnMessages } from './acp-turn-messages'

type StepState = {
  phase: 'idle' | 'replying' | 'reply-ended'
  boundaries: number
}

export class AcpTurnStepBoundaries {
  private readonly turns = new Map<string, StepState>()

  constructor(private readonly enabled: boolean) {}

  /** Emit a stream close and reply-boundary marker when a new model step begins after a completed
   *  visible reply with no following tool call. */
  events(input: {
    turn: string | undefined
    update: SessionUpdate
    isProviderRetry: boolean
    numbered: boolean
    messages: AcpTurnMessages
    running: string | undefined
    join: ProviderTimelineJoin
  }): ProviderTimelineEvent[] {
    const { turn, update, isProviderRetry, numbered, messages, running, join } = input
    if (turn === undefined) {
      return []
    }
    const boundary = this.advance(turn, update, isProviderRetry)
    if (boundary === null) {
      return []
    }
    const closed = numbered ? messages.closeOpen(turn, running) : undefined
    const close: ProviderTimelineEvent[] = closed
      ? [{ type: 'text.close', item: { id: closed }, join }]
      : numbered
        ? []
        : [{ type: 'text.close', item: { stream: 'agent_message_chunk' }, join }]
    return [
      ...close,
      {
        type: 'item.update',
        item: messages.boundaryKey(turn, boundary),
        body: {
          kind: 'status',
          text: '',
          presentation: AGENT_SESSION_REPLY_BOUNDARY_PRESENTATION
        },
        join
      }
    ]
  }

  /** Returns the 1-based boundary ordinal when a new model step begins after a completed visible
   *  reply with no following tool call; null otherwise. */
  advance(turn: string, update: SessionUpdate, isProviderRetry: boolean): number | null {
    if (!this.enabled || isProviderRetry) {
      return null
    }
    let state = this.turns.get(turn)
    if (!state) {
      state = { phase: 'idle', boundaries: 0 }
      this.turns.set(turn, state)
    }
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        if (update.content.type !== 'text') {
          return null
        }
        const hasText = update.content.text.trim().length > 0
        if (state.phase === 'reply-ended') {
          state.boundaries += 1
          state.phase = hasText ? 'replying' : 'idle'
          return state.boundaries
        }
        if (hasText) {
          state.phase = 'replying'
        }
        return null
      }
      case 'usage_update': {
        if (state.phase === 'replying') {
          state.phase = 'reply-ended'
          return null
        }
        if (state.phase === 'reply-ended') {
          // A second step's usage_update arrived with no tool_call after the first: tool-only wakeup.
          state.boundaries += 1
          state.phase = 'idle'
          return state.boundaries
        }
        return null
      }
      case 'agent_thought_chunk': {
        if (state.phase === 'reply-ended') {
          state.boundaries += 1
          state.phase = 'idle'
          return state.boundaries
        }
        return null
      }
      case 'tool_call': {
        // Tool calls directly after usage_update belong to that same step (pre-tool narration).
        state.phase = 'idle'
        return null
      }
      default:
        return null
    }
  }

  end(turn: string): void {
    this.turns.delete(turn)
  }

  dispose(): void {
    this.turns.clear()
  }
}

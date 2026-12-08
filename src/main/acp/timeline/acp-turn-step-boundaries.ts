// Detect in-turn wakeups after a visible reply for ACP dialects where `usage_update` closes each
// model step before its requested tool calls run (agy acp).

import {
  AGENT_SESSION_REPLY_BOUNDARY_FRAME,
  AGENT_SESSION_REPLY_BOUNDARY_TEXT
} from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { ACP_ANONYMOUS_TEXT_STREAM, type AcpTurnMessages } from './acp-turn-messages'

type StepState = {
  phase: 'idle' | 'replying' | 'reply-ended' | 'wakeup-after-reply'
  boundaries: number
  /** The model step has streamed text and not yet reported usage or requested a tool. */
  streaming: boolean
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
        : [{ type: 'text.close', item: { stream: ACP_ANONYMOUS_TEXT_STREAM }, join }]
    return [
      ...close,
      {
        type: 'item.update',
        item: messages.boundaryKey(turn, boundary),
        body: {
          kind: 'status',
          text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
          providerFrame: { ...AGENT_SESSION_REPLY_BOUNDARY_FRAME, payload: journalPayload('') }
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
      state = { phase: 'idle', boundaries: 0, streaming: false }
      this.turns.set(turn, state)
    }
    if (
      update.sessionUpdate === 'agent_message_chunk' ||
      update.sessionUpdate === 'agent_thought_chunk'
    ) {
      state.streaming = true
    } else if (update.sessionUpdate === 'usage_update' || update.sessionUpdate === 'tool_call') {
      state.streaming = false
    }
    const ended = state.phase === 'reply-ended' || state.phase === 'wakeup-after-reply'
    if (update.sessionUpdate === 'user_message_chunk') {
      // A wakeup user/system message ends the prior reply step, so any following tool call opens a new step.
      if (state.phase === 'replying' || state.phase === 'reply-ended') {
        state.phase = 'wakeup-after-reply'
      }
      return null
    }
    if (update.sessionUpdate === 'tool_call') {
      if (state.phase === 'wakeup-after-reply') {
        return this.bound(state, 'idle')
      }
      // Tool calls directly after usage_update belong to that same step (pre-tool narration).
      state.phase = 'idle'
      return null
    }
    if (update.sessionUpdate === 'usage_update') {
      if (state.phase === 'replying') {
        state.phase = 'reply-ended'
        return null
      }
      // A second step's usage_update with no tool_call after the first: tool-only wakeup.
      return ended ? this.bound(state, 'idle') : null
    }
    if (update.sessionUpdate === 'agent_thought_chunk') {
      return ended ? this.bound(state, 'idle') : null
    }
    if (update.sessionUpdate !== 'agent_message_chunk' || update.content.type !== 'text') {
      return null
    }
    const hasText = update.content.text.trim().length > 0
    if (ended) {
      return this.bound(state, hasText ? 'replying' : 'idle')
    }
    if (hasText) {
      state.phase = 'replying'
    }
    return null
  }

  /** True while the turn's current model step is still streaming its reasoning or reply. */
  streaming(turn: string): boolean {
    return this.turns.get(turn)?.streaming === true
  }

  private bound(state: StepState, phase: StepState['phase']): number {
    state.boundaries += 1
    state.phase = phase
    return state.boundaries
  }

  end(turn: string): void {
    this.turns.delete(turn)
  }

  dispose(): void {
    this.turns.clear()
  }
}

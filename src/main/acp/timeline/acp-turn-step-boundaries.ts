// Detect in-turn wakeups/send-backs after a visible reply for ACP dialects whose wire events
// distinguish a completed words-only step from pre-tool narration (agy acp, omp acp).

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
import {
  ACP_ANONYMOUS_TEXT_STREAM,
  acpNamedTextKey,
  type AcpTurnMessages
} from './acp-turn-messages'

export type AcpTurnStepBoundaryMode = {
  usageEndsModelStep?: boolean
  planOrMessageIdEndsReply?: boolean
}

type StepState = {
  phase: 'idle' | 'replying' | 'reply-ended' | 'wakeup-after-reply'
  boundaries: number
  /** `messageId` of the open visible reply in `phase === 'replying'`, when tagged by the agent. */
  replyMessageId?: string
}

type StepBoundary = {
  ordinal: number
  replyMessageId?: string
}

export class AcpTurnStepBoundaries {
  private readonly turns = new Map<string, StepState>()
  private readonly usageEndsModelStep: boolean
  private readonly planOrMessageIdEndsReply: boolean

  constructor(mode: AcpTurnStepBoundaryMode) {
    this.usageEndsModelStep = mode.usageEndsModelStep === true
    this.planOrMessageIdEndsReply = mode.planOrMessageIdEndsReply === true
  }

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
    const closed = boundary.replyMessageId
      ? acpNamedTextKey(boundary.replyMessageId, 'assistant')
      : numbered
        ? messages.closeOpen(turn, running)
        : undefined
    const close: ProviderTimelineEvent[] = closed
      ? [{ type: 'text.close', item: { id: closed }, join }]
      : numbered
        ? []
        : [{ type: 'text.close', item: { stream: ACP_ANONYMOUS_TEXT_STREAM }, join }]
    return [
      ...close,
      {
        type: 'item.update',
        item: messages.boundaryKey(turn, boundary.ordinal),
        body: {
          kind: 'status',
          text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
          providerFrame: { ...AGENT_SESSION_REPLY_BOUNDARY_FRAME, payload: journalPayload('') }
        },
        join
      }
    ]
  }

  /** Returns the 1-based boundary ordinal (and closed reply messageId, if any) when a new model
   *  step begins after a completed visible reply with no following tool call; null otherwise. */
  advance(turn: string, update: SessionUpdate, isProviderRetry: boolean): StepBoundary | null {
    if ((!this.usageEndsModelStep && !this.planOrMessageIdEndsReply) || isProviderRetry) {
      return null
    }
    let state = this.turns.get(turn)
    if (!state) {
      state = { phase: 'idle', boundaries: 0 }
      this.turns.set(turn, state)
    }
    const ended = state.phase === 'reply-ended' || state.phase === 'wakeup-after-reply'
    if (update.sessionUpdate === 'user_message_chunk') {
      // A wakeup user/system message ends the prior reply step, so any following tool call opens a new step.
      if (state.phase === 'replying' || state.phase === 'reply-ended') {
        state.phase = 'wakeup-after-reply'
      }
      return null
    }
    if (this.planOrMessageIdEndsReply && update.sessionUpdate === 'plan') {
      // In OMP, non-empty `plan` right after visible prose (no intervening tool_call) is `todo_reminder`.
      if (state.phase === 'replying' && update.entries.length > 0) {
        state.phase = 'wakeup-after-reply'
      }
      return null
    }
    if (update.sessionUpdate === 'tool_call') {
      if (state.phase === 'wakeup-after-reply') {
        return this.bound(state, 'idle')
      }
      // Tool calls directly after usage_update or prose belong to that same step (pre-tool narration).
      state.phase = 'idle'
      state.replyMessageId = undefined
      return null
    }
    if (update.sessionUpdate === 'usage_update') {
      if (!this.usageEndsModelStep) {
        return null
      }
      if (state.phase === 'replying') {
        state.phase = 'reply-ended'
        return null
      }
      // A second step's usage_update with no tool_call after the first: tool-only wakeup.
      return ended ? this.bound(state, 'idle') : null
    }
    if (update.sessionUpdate === 'agent_thought_chunk') {
      const messageId = update.messageId || undefined
      if (ended || this.switchedMessage(state, messageId)) {
        return this.bound(state, 'idle')
      }
      return null
    }
    if (update.sessionUpdate !== 'agent_message_chunk' || update.content.type !== 'text') {
      return null
    }
    const hasText = update.content.text.trim().length > 0
    const messageId = this.planOrMessageIdEndsReply ? update.messageId || undefined : undefined
    if (ended || this.switchedMessage(state, messageId)) {
      return this.bound(state, hasText ? 'replying' : 'idle', hasText ? messageId : undefined)
    }
    if (hasText) {
      state.phase = 'replying'
      state.replyMessageId = messageId
    }
    return null
  }

  private switchedMessage(state: StepState, messageId: string | undefined): boolean {
    return (
      this.planOrMessageIdEndsReply &&
      state.phase === 'replying' &&
      state.replyMessageId !== undefined &&
      messageId !== undefined &&
      messageId !== state.replyMessageId
    )
  }

  private bound(state: StepState, phase: StepState['phase'], nextMessageId?: string): StepBoundary {
    const replyMessageId = state.replyMessageId
    state.boundaries += 1
    state.phase = phase
    state.replyMessageId = nextMessageId
    return { ordinal: state.boundaries, ...(replyMessageId ? { replyMessageId } : {}) }
  }

  end(turn: string): void {
    this.turns.delete(turn)
  }

  dispose(): void {
    this.turns.clear()
  }
}

// Detect in-turn wakeups after a visible reply for ACP dialects whose wire events
// distinguish a completed words-only step from pre-tool narration (agy acp, omp acp).

import {
  SYSTEM_MESSAGE_OPEN,
  SYSTEM_MESSAGE_PREAMBLE
} from '../../../shared/agent-session/view/messages/antigravity-task-notice-parser'
import { agentSessionReplyBoundaryBody } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { ACP_ANONYMOUS_TEXT_STREAM, type AcpTurnMessages } from './acp-turn-messages'

// Enough for agy's preamble, opening tag and hook marker even when split across chunks.
const MAX_WAKEUP_PREFIX = 256

function isAntigravityStopFeedback(prefix: string): boolean {
  let text = prefix.trimStart()
  if (text.startsWith(SYSTEM_MESSAGE_PREAMBLE)) {
    text = text.slice(SYSTEM_MESSAGE_PREAMBLE.length).trimStart()
  }
  if (!text.startsWith(SYSTEM_MESSAGE_OPEN)) {
    return false
  }
  const body = text.slice(SYSTEM_MESSAGE_OPEN.length).trimStart()
  return body.startsWith('Stop hook blocked termination:')
}

type StepState = {
  phase: 'idle' | 'replying' | 'reply-ended' | 'wakeup-after-reply'
  boundaries: number
  wakeupPrefix?: string
}

export class AcpTurnStepBoundaries {
  private readonly turns = new Map<string, StepState>()

  constructor(private readonly dialect: Pick<AcpDialect, 'usageEndsModelStep' | 'planEndsReply'>) {}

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
        body: { kind: 'status', ...agentSessionReplyBoundaryBody() },
        join
      }
    ]
  }

  /** Returns the 1-based boundary ordinal when a new model step begins after a completed visible
   *  reply with no following tool call; null otherwise. */
  advance(turn: string, update: SessionUpdate, isProviderRetry: boolean): number | null {
    if ((!this.dialect.usageEndsModelStep && !this.dialect.planEndsReply) || isProviderRetry) {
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
        state.wakeupPrefix = this.dialect.usageEndsModelStep ? '' : undefined
      }
      if (state.wakeupPrefix === undefined || update.content.type !== 'text') {
        state.wakeupPrefix = undefined
        return null
      }
      const prefix =
        state.wakeupPrefix +
        update.content.text.slice(0, MAX_WAKEUP_PREFIX - state.wakeupPrefix.length)
      // A blocked Stop sends the model back to work on the same reply, even after usage_update.
      if (isAntigravityStopFeedback(prefix)) {
        state.phase = 'idle'
        state.wakeupPrefix = undefined
      } else {
        state.wakeupPrefix = prefix.length < MAX_WAKEUP_PREFIX ? prefix : undefined
      }
      return null
    }
    if (this.dialect.planEndsReply && update.sessionUpdate === 'plan') {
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
      return null
    }
    if (update.sessionUpdate === 'usage_update') {
      if (!this.dialect.usageEndsModelStep) {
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

  private bound(state: StepState, phase: StepState['phase']): number {
    state.wakeupPrefix = undefined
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

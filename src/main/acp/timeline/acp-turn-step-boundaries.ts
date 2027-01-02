// Detect in-turn wakeups after a visible reply for ACP dialects whose wire events
// distinguish a completed words-only step from pre-tool narration (agy acp, omp acp).

import { agentSessionReplyBoundaryBody } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { ACP_ANONYMOUS_TEXT_STREAM, type AcpTurnMessages } from './acp-turn-messages'

type StepState = {
  phase: 'idle' | 'replying' | 'reply-ended' | 'wakeup-after-reply'
  boundaries: number
  /** A message was echoed since the last reply text. */
  echoed?: boolean
}

export class AcpTurnStepBoundaries {
  private readonly turns = new Map<string, StepState>()

  constructor(
    private readonly dialect: Pick<
      AcpDialect,
      'usageEndsModelStep' | 'planEndsReply' | 'agentPhase'
    >
  ) {}

  /** Emit a stream close and reply-boundary marker when a new model step begins after a completed
   *  visible reply with no following tool call. Usage closes the reply itself: it proves the end. */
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
    const usageEndsReply = this.dialect.usageEndsModelStep && !this.dialect.agentPhase
    const before = usageEndsReply ? this.turns.get(turn)?.phase : undefined
    const boundary = this.advance(turn, update, isProviderRetry, running !== turn)
    const ended = before === 'replying' && this.turns.get(turn)?.phase === 'reply-ended'
    if (boundary === null && !ended) {
      return []
    }
    // Usage already closed a reply it ended; reported idle may still belong to a refused prompt.
    const open = before !== 'reply-ended'
    const closed = numbered && open ? messages.closeOpen(turn, running) : undefined
    const close: ProviderTimelineEvent[] = closed
      ? [{ type: 'text.close', item: { id: closed }, join }]
      : numbered || !open
        ? []
        : [{ type: 'text.close', item: { stream: ACP_ANONYMOUS_TEXT_STREAM }, join }]
    if (boundary === null) {
      return close
    }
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
  advance(
    turn: string,
    update: SessionUpdate,
    isProviderRetry: boolean,
    ownTurn = false
  ): number | null {
    const { usageEndsModelStep, planEndsReply, agentPhase } = this.dialect
    if ((!usageEndsModelStep && !planEndsReply && !agentPhase) || isProviderRetry) {
      return null
    }
    let state = this.turns.get(turn)
    if (!state) {
      state = { phase: 'idle', boundaries: 0 }
      this.turns.set(turn, state)
    }
    if (agentPhase) {
      return this.advanceReported(state, update, agentPhase(update), ownTurn)
    }
    const ended = state.phase === 'reply-ended' || state.phase === 'wakeup-after-reply'
    if (update.sessionUpdate === 'user_message_chunk') {
      // A wakeup user/system message ends the prior reply step, so any following tool call opens a new step.
      if (state.phase === 'replying' || state.phase === 'reply-ended') {
        state.phase = 'wakeup-after-reply'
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

  /** An agent that reports its work starts its next turn inside this one as idle, then working.
   *  Idle alone also follows a refused prompt, while the reply it interrupted goes on. A next turn
   *  that follows at once reports no idle, only a dated start: in a turn of the agent's own, or
   *  after a sent message's echo. A prompt's own start can be reported after its first words. */
  private advanceReported(
    state: StepState,
    update: SessionUpdate,
    reported: 'working' | 'idle' | 'ended' | undefined,
    ownTurn: boolean
  ): number | null {
    if (reported) {
      if (reported !== 'working') {
        if (state.phase === 'replying') {
          state.phase = 'reply-ended'
        }
      } else if (
        state.phase === 'reply-ended' ||
        (state.phase === 'replying' &&
          (ownTurn || state.echoed) &&
          update.sessionUpdate === 'session_info_update' &&
          update.updatedAt)
      ) {
        state.phase = 'wakeup-after-reply'
      }
      return null
    }
    if (update.sessionUpdate === 'user_message_chunk') {
      state.echoed = true
      return null
    }
    const reply =
      update.sessionUpdate === 'agent_message_chunk' &&
      update.content.type === 'text' &&
      update.content.text.trim().length > 0
    if (
      !reply &&
      update.sessionUpdate !== 'agent_thought_chunk' &&
      update.sessionUpdate !== 'tool_call'
    ) {
      return null
    }
    if (reply) {
      state.echoed = false
    }
    // Substantive thought or tool work before another working report resumes the reply.
    if (!reply && state.phase === 'reply-ended') {
      state.phase = 'idle'
    }
    if (state.phase === 'wakeup-after-reply') {
      return this.bound(state, reply ? 'replying' : 'idle')
    }
    if (reply) {
      state.phase = 'replying'
    }
    return null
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

import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpStructuredTurnsDeps, AcpTurnSend } from './acp-turn-dispatch-contract'

// Past this much silence after a finished assistant reply with no running calls or open requests,
// assume the ACP server dropped the session/prompt response so the turn does not spin forever.
export const ACP_PROMPT_REPLY_QUIET_MS = 60_000

const PASSIVE_PROMPT_EVENTS = new Set([
  'context.usage',
  'text.close',
  'turn.open',
  'input.accepted',
  'turn.end',
  'session.ended'
])

export type AcpPromptObserver = {
  observe(events: readonly ProviderTimelineEvent[]): void
  awaitRequests(open: boolean): void
  dispose(): void
}

/** Bounds how long a prompted turn waits for session/prompt to resolve after its final reply. */
export class AcpPromptReplyQuiet implements AcpPromptObserver {
  private timer: ReturnType<typeof setTimeout> | null = null
  private replied = false
  private lastReplyAt = 0
  private asking = false
  private disposed = false
  private didRecycle = false

  constructor(
    private readonly deps: Pick<
      AcpStructuredTurnsDeps,
      'lane' | 'now' | 'agentName' | 'promptReplyQuietMs' | 'onPromptQuietTimeout'
    >,
    private readonly armedSend: () => AcpTurnSend | null,
    private readonly finishQuiet: (send: AcpTurnSend) => void
  ) {
    deps.lane.agentTurn?.bindPromptObserver?.(this)
  }

  get recycled(): boolean {
    return this.didRecycle
  }

  reset(): void {
    this.replied = false
    this.lastReplyAt = 0
    this.stop()
  }

  observe(events: readonly ProviderTimelineEvent[]): void {
    if (this.disposed || events.length === 0) {
      return
    }
    if (!this.canSchedule()) {
      this.reset()
      return
    }
    let sawAssistantText = false
    let sawOtherSubstantive = false
    for (const event of events) {
      if (event.type === 'text.delta' && event.channel === 'assistant' && !event.producer) {
        if (event.text.trim().length > 0) {
          sawAssistantText = true
        }
      } else if (!PASSIVE_PROMPT_EVENTS.has(event.type)) {
        sawOtherSubstantive = true
      }
    }
    if (sawOtherSubstantive) {
      this.replied = false
      this.stop()
      return
    }
    if (sawAssistantText) {
      this.replied = true
      this.lastReplyAt = this.deps.now()
      this.schedule()
    }
  }

  awaitRequests(open: boolean): void {
    this.asking = open
    if (open) {
      this.stop()
    } else {
      // Answering a permission or question resumes agent work; wait for a new final reply.
      this.reset()
    }
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private canSchedule(): AcpTurnSend | null {
    const send = this.armedSend()
    const translator = this.deps.lane.translator
    return !send ||
      this.disposed ||
      this.asking ||
      translator?.promptCanSettleQuietly?.() !== true ||
      (translator.backgroundTasks?.runningIds.length ?? 0) > 0 ||
      (translator.subagents?.openIds.length ?? 0) > 0
      ? null
      : send
  }

  private schedule(): void {
    this.stop()
    if (!this.replied || !this.canSchedule()) {
      return
    }
    const at = this.lastReplyAt
    const delay = Math.max(0, this.deps.promptReplyQuietMs ?? ACP_PROMPT_REPLY_QUIET_MS)
    this.timer = setTimeout(() => {
      this.timer = null
      const send = this.replied ? this.canSchedule() : null
      if (!send) {
        return
      }
      this.replied = false
      this.didRecycle = true
      const { lane, agentName, onPromptQuietTimeout } = this.deps
      lane.apply(lane.translator.promptResult(send.clientMessageId, { stopReason: 'end_turn' }, at))
      this.finishQuiet(send)
      onPromptQuietTimeout?.(`${agentName} did not answer prompt completion`)
    }, delay)
  }
}

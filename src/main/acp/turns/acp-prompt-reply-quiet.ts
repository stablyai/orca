import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpStructuredTurnsDeps, AcpTurnSend } from './acp-turn-dispatch-contract'

/** Silence after a finished assistant reply with nothing of the prompt's own still running. */
export const ACP_PROMPT_REPLY_QUIET_MS = 60_000
/**
 * Longer silence when background or subagent work is still recorded running: `agy` can hold
 * `session/prompt` open indefinitely on an orphaned child process of a subagent (#80148), long
 * after the final reply rendered. A genuinely running background command stays untouched; only
 * the turn settles, and the command demotes to a background task as at a normal turn end.
 */
export const ACP_PROMPT_ORPHAN_QUIET_MS = 600_000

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

/**
 * Bounds how long a prompted turn waits for `session/prompt` after its final reply. Restricted
 * to dialects whose next prompt may overlap the unanswered one (`promptSteers`), so settling
 * here never strands the following send behind a pending wire prompt.
 */
export class AcpPromptReplyQuiet implements AcpPromptObserver {
  private timer: ReturnType<typeof setTimeout> | null = null
  private replied = false
  private lastReplyAt = 0
  private asking = false
  private disposed = false

  constructor(
    private readonly deps: Pick<AcpStructuredTurnsDeps, 'lane' | 'now' | 'dialect'>,
    private readonly armedSend: () => AcpTurnSend | null,
    private readonly finishQuiet: (send: AcpTurnSend, at: number) => void
  ) {
    deps.lane.agentTurn.bindPromptObserver(this)
  }

  observe(events: readonly ProviderTimelineEvent[]): void {
    if (this.disposed || events.length === 0) {
      return
    }
    if (!this.canSettle()) {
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

  reset(): void {
    this.replied = false
    this.lastReplyAt = 0
    this.stop()
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  private stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private canSettle(): AcpTurnSend | null {
    const send = this.armedSend()
    return !send ||
      this.disposed ||
      this.asking ||
      this.deps.dialect?.promptSteers !== true ||
      !this.deps.lane.translator.promptCanSettleQuietly()
      ? null
      : send
  }

  private hasLingeringWork(): boolean {
    const translator = this.deps.lane.translator
    return (
      translator.backgroundTasks.runningIds.length > 0 ||
      translator.subagents.hasOpen ||
      translator.children.hasActiveCalls()
    )
  }

  private schedule(): void {
    this.stop()
    if (!this.replied || !this.canSettle()) {
      return
    }
    const delay = this.hasLingeringWork() ? ACP_PROMPT_ORPHAN_QUIET_MS : ACP_PROMPT_REPLY_QUIET_MS
    this.timer = setTimeout(() => {
      this.timer = null
      const send = this.replied ? this.canSettle() : null
      if (!send) {
        return
      }
      this.replied = false
      this.finishQuiet(send, this.lastReplyAt)
    }, delay)
    this.timer.unref?.()
  }
}

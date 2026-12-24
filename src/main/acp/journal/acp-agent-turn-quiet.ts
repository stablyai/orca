import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

// Models may pause this long between frames mid-reply.
const QUIET_MS = 20_000
// Running calls may be slow commands; past this they continue as background tasks.
const CALL_QUIET_MS = 120_000
// A stuck model still counts as busy, so its silence must end too.
const BUSY_QUIET_LIMIT_MS = 600_000
// The last text can trail the idle answer.
const IDLE_SETTLE_MS = 1_000
const PASSIVE_TURN_EVENTS = new Set(['context.usage', 'turn.end', 'session.ended'])

type AcpAgentTurnLane = {
  readonly translator: AcpTimelineTranslator
  apply(events: readonly ProviderTimelineEvent[]): void
  /** An agent turn ended: nothing more of it streams. */
  agentTurnEnded?(): void
  /** The agent's own turn reported session loss; retire the child. */
  sessionLost?(error: Error): void
}

/** Unprompted agent work has no end of its own; quiet, Stop or the next send ends it. */
export class AcpAgentTurnQuiet {
  probe?: () => Promise<boolean>
  private timer: ReturnType<typeof setTimeout> | null = null
  private limit: ReturnType<typeof setTimeout> | undefined
  private asking = false
  private disposed = false

  constructor(
    private readonly lane: AcpAgentTurnLane,
    private readonly now: () => number
  ) {}

  /** Lane activity restarts the quiet period; an open request waits for its person. */
  restart(calls = this.lane.translator.agentTurnCalls()): void {
    this.stop()
    if (calls === null || this.asking || this.disposed) {
      return
    }
    const at = this.now()
    const finish = (): void => {
      this.stop()
      const events = this.lane.translator.endAgentTurn(at)
      this.lane.apply(events)
      if (events.length > 0) {
        this.lane.agentTurnEnded?.()
        this.retireLostSession()
      }
    }
    this.limit = setTimeout(finish, BUSY_QUIET_LIMIT_MS)
    const timer = setTimeout(
      async () => {
        if (this.probe) {
          const busy = await this.probe()
          if (!busy) {
            await new Promise((resolve) => setTimeout(resolve, IDLE_SETTLE_MS))
          }
          if (this.timer !== timer) {
            return
          }
          if (busy) {
            timer.refresh()
            return
          }
        }
        finish()
      },
      calls.running ? CALL_QUIET_MS : QUIET_MS
    )
    this.timer = timer
  }

  /** Only substantive updates refresh an open agent turn; metadata and usage frames do not. */
  observe(events: readonly ProviderTimelineEvent[]): void {
    const calls = this.lane.translator.agentTurnCalls()
    if (calls === null) {
      this.stop()
    } else if (events.some((event) => !PASSIVE_TURN_EVENTS.has(event.type))) {
      this.restart(calls)
    }
  }

  /** Whether the agent is waiting on a request the person has not answered. */
  awaitRequests(open: boolean): void {
    this.asking = open
    this.restart()
  }

  /** Returns whether an agent turn ended. */
  end(stopReason?: string, cancel?: AcpPromptCancel): boolean {
    const events = this.lane.translator.endAgentTurn(this.now(), stopReason, cancel)
    if (events.length > 0) {
      this.lane.apply(events)
      this.lane.agentTurnEnded?.()
    }
    return events.length > 0
  }

  /** When the agent's own turn reported session loss, end that turn and retire the child so no
   *  send reaches it. Without a recorded loss nothing changes. */
  retireLostSession(): void {
    const lost = this.lane.translator.failures.takeSessionLoss()
    if (lost) {
      this.end()
      this.lane.sessionLost?.(lost)
    }
  }

  /** Unprompted work asking nothing ends without a cancel; its running calls continue as
   *  background tasks. Returns whether that ended the agent turn. */
  endUnasked(): boolean {
    return !this.asking && this.end()
  }

  dispose(): void {
    this.disposed = true
    this.stop()
  }

  stop(): void {
    clearTimeout(this.limit)
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}

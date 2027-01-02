import { getSystemAwakeClock } from '../../power/awake-clock'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

// Models may pause this long between frames mid-reply.
const QUIET_MS = 20_000
// Slow commands and unstreamed model steps; past this a running call continues as a background task.
const SILENT_WORK_QUIET_MS = 120_000
const PASSIVE_TURN_EVENTS = new Set(['context.usage', 'turn.end', 'session.ended'])

type AcpAgentTurnLane = {
  readonly translator: AcpTimelineTranslator
  apply(events: readonly ProviderTimelineEvent[]): void
  /** An agent turn ended: nothing more of it streams. */
  agentTurnEnded?(): void
  /** The agent's own turn reported session loss; retire the child. */
  sessionLost?(error: Error): void
}

type AwakeClockMark = {
  awakeAt: number
  sleepGeneration: number
}

/** Unprompted agent work rarely reports its end (`usageEndsAgentTurn`); else quiet, Stop or the
 *  next send ends it. */
export class AcpAgentTurnQuiet {
  private timer: ReturnType<typeof setTimeout> | null = null
  private asking = false
  private disposed = false
  private turnStart: AwakeClockMark | null = null

  constructor(
    private readonly lane: AcpAgentTurnLane,
    private readonly now: () => number
  ) {}

  /** Lane activity restarts the quiet period; an open request waits for its person. */
  restart(
    calls = this.lane.translator.agentTurnCalls(),
    at = this.now(),
    activityAwake?: number
  ): void {
    this.stop()
    if (calls === null) {
      this.turnStart = null
      return
    }
    if (this.asking || this.disposed) {
      return
    }
    const armed = this.markClock()
    const lastActivityAwake = activityAwake ?? armed.awakeAt
    this.turnStart ??= armed
    const quietMs =
      calls.running || this.lane.translator.dialect.sendsWholeMessages
        ? SILENT_WORK_QUIET_MS
        : QUIET_MS
    this.timer = setTimeout(() => {
      this.timer = null
      // The computer slept, and the agent with it, so its silence says nothing.
      if (this.sleptSince(armed.sleepGeneration)) {
        this.restart(undefined, at, lastActivityAwake)
        return
      }
      const durationMs = this.awakeDurationMs(lastActivityAwake)
      const events = this.lane.translator
        .endAgentTurn(at, undefined, undefined, durationMs)
        .map((event) =>
          event.type === 'turn.end' && event.outcome === 'success'
            ? { ...event, endInferred: true as const }
            : event
        )
      if (events.length > 0) {
        this.turnStart = null
      }
      this.lane.apply(events)
      if (events.length > 0) {
        this.lane.agentTurnEnded?.()
        this.retireLostSession()
      }
    }, quietMs)
  }

  /** Only substantive updates refresh an open agent turn; metadata and usage frames do not. */
  observe(events: readonly ProviderTimelineEvent[]): void {
    const calls = this.lane.translator.agentTurnCalls()
    if (calls === null) {
      this.turnStart = null
      this.stop()
      return
    }
    if (this.turnStart === null || events.some((event) => event.type === 'turn.open')) {
      this.turnStart = this.markClock()
    }
    if (events.some((event) => !PASSIVE_TURN_EVENTS.has(event.type))) {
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
    const durationMs = this.awakeDurationMs()
    const events = this.lane.translator.endAgentTurn(this.now(), stopReason, cancel, durationMs)
    if (events.length > 0) {
      this.turnStart = null
      this.stop()
      this.lane.apply(events)
      this.lane.agentTurnEnded?.()
    }
    return events.length > 0
  }

  /** The agent reported its own turn over. */
  finish(): void {
    if (this.end()) {
      this.retireLostSession()
    }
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
    this.turnStart = null
    this.stop()
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private markClock(): AwakeClockMark {
    const clock = getSystemAwakeClock()
    const awakeAt = clock.now()
    return { awakeAt, sleepGeneration: clock.sleepGeneration() }
  }

  private sleptSince(generation: number): boolean {
    const clock = getSystemAwakeClock()
    return clock.sleepGeneration() !== generation || !clock.settled(0)
  }

  private awakeDurationMs(endAwake?: number): number | undefined {
    const start = this.turnStart
    if (!start) {
      return undefined
    }
    const clock = getSystemAwakeClock()
    const nowAwake = clock.now()
    if (clock.sleepGeneration() === start.sleepGeneration && clock.settled(0)) {
      return undefined
    }
    return Math.max(0, Math.round((endAwake ?? nowAwake) - start.awakeAt))
  }
}

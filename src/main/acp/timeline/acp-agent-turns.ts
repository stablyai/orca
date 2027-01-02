import { randomUUID } from 'node:crypto'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpBackgroundTaskTimeline } from './acp-background-task-timeline'
import type { AcpToolTimeline } from './acp-tool-timeline'
import type { AcpTurnMessages } from './acp-turn-messages'

// Frames that trail a Stop are the stopped work's, not new work.
const STOP_GRACE_MS = 5_000

/** Work the agent resumes unprompted gets its own turn; the agent ends it only where its dialect
 *  has `usageEndsAgentTurn`. */
export class AcpAgentTurns {
  private open?: string
  private candidate?: string
  private settlingWakeTurn?: string
  private stoppedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly dialect: AcpDialect,
    private readonly tools: AcpToolTimeline,
    private readonly backgroundTasks: AcpBackgroundTaskTimeline,
    private readonly messages: AcpTurnMessages
  ) {}

  /** Candidate id for substantive frames arriving while no turn is open; commits only on `commitWake`. */
  mint(opens: boolean, at: number, update?: SessionUpdate): string | undefined {
    this.candidate = undefined
    if (
      !opens ||
      !this.dialect.reactiveWakeups ||
      at < this.stoppedAt + STOP_GRACE_MS ||
      // Trailing status of a call whose turn already ended starts no work.
      (update?.sessionUpdate === 'tool_call_update' && this.tools.ended(update.toolCallId))
    ) {
      return undefined
    }
    this.candidate = `agent:${randomUUID()}`
    return this.candidate
  }

  /** Commit a newly opened wake turn; unconfirmed wake-pinned tasks settle when it ends. */
  commitWake(turn: string | undefined, events: ProviderTimelineEvent[]): void {
    const candidate = this.candidate
    this.candidate = undefined
    if (!events.length || candidate === undefined || turn !== candidate) {
      return
    }
    this.open = candidate
    const calls = this.tools.backgrounded.reportCallIds()
    if (calls.length) {
      const opener = events.find((event) => event.type === 'turn.open')
      if (opener) {
        opener.originCallIds = calls
      }
    }
    if (this.dialect.wakeSettlesBackgroundTasks) {
      this.settlingWakeTurn = candidate
    }
  }

  /** Releases the agent turn if it is the active one; a Stop holds off new ones briefly. */
  take(active: string | undefined, at: number, stopReason: string): string | undefined {
    if (stopReason === 'cancelled') {
      this.stoppedAt = at
    }
    if (this.open === undefined || this.open !== active) {
      return undefined
    }
    const open = this.open
    this.open = undefined
    if (stopReason !== 'cancelled') {
      this.messages.interrupt(open)
    }
    return open
  }

  /** A new send supersedes the Stop grace. */
  resume(): void {
    this.stoppedAt = Number.NEGATIVE_INFINITY
  }

  /** The active agent turn's calls; null when no agent turn is active. */
  calls(active: string | undefined): { running: boolean; ids: () => string[] } | null {
    const open = this.open
    return open === undefined || open !== active
      ? null
      : { running: this.tools.running(open), ids: () => this.tools.runningIds(open) }
  }

  /** A normal end with calls still running means the agent backgrounded them; after Orca's own
   *  cancel they were stopped, not backgrounded. Non-cancel failures settle in-turn tasks to
   *  unverifiable and preserve remaining open calls as unverifiable so idle eviction does not kill
   *  work still running in the agent; concurrent steers transfer live-dock ownership. */
  background(turn: string, ending: AcpTurnEnding, thread: string): ProviderTimelineEvent[] {
    const join = { thread, turn }
    const wakeTurn = this.settlingWakeTurn === turn
    if (wakeTurn) {
      this.settlingWakeTurn = undefined
    }
    // Only a Stop or close cuts off what the agent still streams of a message of its own.
    if (ending.cancel === 'steer' || (!ending.cancel && ending.stopReason !== 'cancelled')) {
      this.messages.interrupt(turn, true)
    }
    if (ending.cancel !== undefined || ending.stopReason === 'cancelled') {
      return [
        ...this.settleWakePinned(turn, ending.at, join, wakeTurn),
        ...this.backgroundTasks.translate(
          this.tools.backgrounded.settleInTurn(turn, 'idle', ending.at),
          join,
          ending.at
        )
      ]
    }
    if (ending.stopReason !== 'end_turn') {
      const wakeSettled = this.settleWakePinned(turn, ending.at, join, false)
      this.backgroundTasks.touchWakePinned(ending.at)
      const settled = this.backgroundTasks.translate(
        this.tools.backgrounded.settleInTurn(turn, 'unverifiable', ending.at),
        join,
        ending.at
      )
      const filter = this.dialect.canOutliveFailedTurn
      if (!this.dialect.reactiveWakeups || !filter) {
        return [...wakeSettled, ...settled]
      }
      const { events, tasks } = this.tools.background(turn, join, {
        at: ending.at,
        unverifiable: true,
        formatLabel: this.dialect.backgroundTaskLabel,
        include: (call) =>
          filter(call) || (this.dialect.inTurnBackgroundExecute === true && call.execute === true)
      })
      return [
        ...wakeSettled,
        ...settled,
        ...events,
        ...this.backgroundTasks.translate(tasks, join, ending.at)
      ]
    }
    const { nextTurn } = ending
    if (nextTurn !== undefined) {
      this.tools.backgrounded.transferInTurn(turn, nextTurn)
    } else {
      this.demote(turn, ending.at)
    }
    if (!this.dialect.reactiveWakeups) {
      return []
    }
    const wakeSettled = this.settleWakePinned(turn, ending.at, join, wakeTurn)
    this.backgroundTasks.touchWakePinned(ending.at)
    const liveInTurn =
      nextTurn !== undefined &&
      (this.dialect.inTurnBackgroundExecute === true ||
        this.dialect.inTurnBackgroundCall !== undefined)
    const { events, tasks } = this.tools.background(turn, join, {
      at: ending.at,
      detaches: this.dialect.canOutliveTurn,
      formatLabel: this.dialect.backgroundTaskLabel,
      ...(liveInTurn
        ? {
            liveInTurn: true,
            ...(this.dialect.inTurnBackgroundCall
              ? { liveInclude: this.dialect.inTurnBackgroundCall }
              : { liveExecuteOnly: true }),
            ownerTurn: nextTurn
          }
        : {})
    })
    const tracked = this.dialect.detachedCallsReportNoEnd
      ? tasks.map((task) => ({ ...task, wakePinned: true as const }))
      : tasks
    return [...wakeSettled, ...events, ...this.backgroundTasks.translate(tracked, join, ending.at)]
  }

  private settleWakePinned(
    turn: string,
    at: number,
    join: ProviderTimelineJoin,
    includeUnconfirmed: boolean
  ): ProviderTimelineEvent[] {
    const exited = this.backgroundTasks.wakePinnedExited()
    if (!includeUnconfirmed) {
      return this.settleWakeTaskIds(exited, at, join)
    }
    const unconfirmed = this.backgroundTasks.wakePinnedUnconfirmed(turn)
    const ids = exited.length === 0 ? unconfirmed : [...new Set([...unconfirmed, ...exited])]
    return this.settleWakeTaskIds(ids, at, join)
  }

  private settleWakeTaskIds(
    taskIds: readonly string[],
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    // OpenCode v2 sends no per-shell completion notice (anomalyco/opencode#67647); settle on wake end or exited local pid.
    if (taskIds.length === 0) {
      return []
    }
    const updates = taskIds.map((taskId) => ({
      taskId,
      state: 'unverifiable' as const,
      settledAt: at
    }))
    for (const settled of updates) {
      this.tools.backgrounded.settleExternal(settled)
    }
    return this.backgroundTasks.translate(updates, join, at)
  }

  /** Hand off still-running calls when a new turn preempts an active turn. */
  preempt(turn: string, at: number, thread: string): ProviderTimelineEvent[] {
    this.take(turn, at, 'end_turn')
    return this.background(turn, { stopReason: 'end_turn', at }, thread)
  }

  /** Remove live-dock visibility for in-turn tasks still running when their turn closes. */
  demote(turn: string, at: number): void {
    this.backgroundTasks.removeLive(this.tools.backgrounded.demoteInTurn(turn, at), at)
  }
}

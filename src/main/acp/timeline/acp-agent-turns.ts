import { randomUUID } from 'node:crypto'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpBackgroundTaskTimeline } from './acp-background-task-timeline'
import type { AcpToolTimeline } from './acp-tool-timeline'

// Frames that trail a Stop are the stopped work's, not new work.
const STOP_GRACE_MS = 5_000

/** Work the agent resumes unprompted gets its own turn; nothing from the agent ends it. */
export class AcpAgentTurns {
  private open?: string
  private stoppedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly dialect: AcpDialect,
    private readonly tools: AcpToolTimeline,
    private readonly backgroundTasks: AcpBackgroundTaskTimeline
  ) {}

  /** A new turn for substantive frames arriving while none is open; a backgrounded call's
   *  own report updates its task in place. */
  mint(opens: boolean, at: number, update?: SessionUpdate): string | undefined {
    if (
      !opens ||
      !this.dialect.reactiveWakeups ||
      at < this.stoppedAt + STOP_GRACE_MS ||
      // Trailing status of a call whose turn already ended starts no work.
      (update?.sessionUpdate === 'tool_call_update' && this.tools.ended(update.toolCallId))
    ) {
      return undefined
    }
    this.open = `agent:${randomUUID()}`
    return this.open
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
    if (ending.cancel !== undefined || ending.stopReason === 'cancelled') {
      return this.backgroundTasks.translate(
        this.tools.backgrounded.settleInTurn(turn, 'idle', ending.at),
        join
      )
    }
    if (ending.stopReason !== 'end_turn') {
      const settled = this.backgroundTasks.translate(
        this.tools.backgrounded.settleInTurn(turn, 'unverifiable', ending.at),
        join
      )
      const filter = this.dialect.canOutliveFailedTurn
      if (!this.dialect.reactiveWakeups || !filter) {
        return settled
      }
      const { events, tasks } = this.tools.background(turn, join, {
        at: ending.at,
        unverifiable: true,
        include: filter
      })
      return [...settled, ...events, ...this.backgroundTasks.translate(tasks, join)]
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
    const liveInTurn = nextTurn !== undefined && this.dialect.inTurnBackgroundExecute === true
    const { events, tasks } = this.tools.background(
      turn,
      join,
      liveInTurn
        ? { liveInTurn: true, liveExecuteOnly: true, ownerTurn: nextTurn, at: ending.at }
        : undefined
    )
    return [...events, ...this.backgroundTasks.translate(tasks, join)]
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

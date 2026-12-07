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
  private wakeSettlements: string[] = []

  constructor(
    private readonly dialect: AcpDialect,
    private readonly tools: AcpToolTimeline,
    private readonly backgroundTasks: AcpBackgroundTaskTimeline
  ) {}

  /** A substantive frame mints the wake turn only when nothing else supplied one. */
  wakeTurn(
    substantive: boolean,
    offered: string | undefined,
    at: number,
    update?: SessionUpdate
  ): string | undefined {
    return offered ?? this.mint(substantive, at, update)
  }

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
    // A dialect with wake-settled tasks reports no per-task completion: in v2 the wake itself is
    // the only evidence the job finished, so its pinned tasks settle here as visibility lost
    // rather than any outcome. Drained alongside the turn open so they join the wake turn.
    if (this.dialect.wakeSettlesBackgroundTasks) {
      this.wakeSettlements.push(...this.backgroundTasks.runningIds)
    }
    this.open = `agent:${randomUUID()}`
    return this.open
  }

  /** Tasks settled by the wake that minted the open turn, as timeline events, once. */
  takeWakeSettlements(join: { thread: string; turn?: string }): ProviderTimelineEvent[] {
    // A dropped mint queues the same ids a genuine wake queues again; settle each once.
    const ids = [...new Set(this.wakeSettlements.splice(0))]
    return this.backgroundTasks.translate(
      ids.map((taskId) => ({ taskId, state: 'unverifiable' as const })),
      join
    )
  }

  /** Releases the agent turn if it is the active one; a Stop holds off new ones briefly. */
  take(active: string | undefined, at: number, stopReason: string): string | undefined {
    if (stopReason === 'cancelled') {
      this.stoppedAt = at
    }
    const open = this.open
    this.open = undefined
    return open !== undefined && open === active ? open : undefined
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
   *  cancel they were stopped, not backgrounded. In-turn tasks settle on abnormal/cancelled ends,
   *  transfer ownership when yielding straight to a concurrent steer, and leave live child work on
   *  idle ends so idle sessions are never pinned busy. */
  background(turn: string, ending: AcpTurnEnding, thread: string): ProviderTimelineEvent[] {
    const join = { thread, turn }
    if (ending.stopReason !== 'end_turn' || ending.cancel !== undefined) {
      const state =
        ending.cancel !== undefined || ending.stopReason === 'cancelled' ? 'idle' : 'unverifiable'
      return this.backgroundTasks.translate(
        this.tools.settleInTurnBackgrounded(turn, state, ending.at),
        join
      )
    }
    const { nextTurn } = ending
    if (nextTurn !== undefined) {
      this.tools.transferInTurnBackgrounded(turn, nextTurn)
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

  /** Remove live-dock visibility for in-turn tasks still running when their turn closes. */
  demote(turn: string, at: number): void {
    this.backgroundTasks.removeLive(this.tools.demoteInTurnBackgrounded(turn), at)
  }
}

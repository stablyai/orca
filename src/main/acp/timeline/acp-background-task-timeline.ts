import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  backgroundTaskJournalBody,
  canReplaceBackgroundTaskState,
  isSettledBackgroundTaskState
} from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AcpBackgroundTaskUpdate, AcpDialect } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { acpBackgroundTaskRemovedEvidence } from './acp-background-task-child-work'
import { UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS } from './acp-tool-background-handoff'
import type { AcpToolTimeline } from './acp-tool-timeline'
import type { AcpLocalPidProbe } from './acp-local-pid-probe'

export {
  probeLocalPid,
  type AcpLocalPidProbe,
  type AcpLocalPidProbeResult
} from './acp-local-pid-probe'

/** Retain running snapshots and bounded settled labels; the assembler owns durable placement. */
export class AcpBackgroundTaskTimeline {
  private readonly running = new Map<string, NativeChatBackgroundTaskBlock>()
  /** Monotonic instance token per running entry so a stale dismiss cannot clear a reused taskId. */
  private readonly runningVersion = new Map<string, number>()
  private nextRunVersion = 0
  /** Tasks pinned from receipts without completion notices: taskId -> last confirming turn and bounded hold. */
  private readonly wakePinned = new Map<
    string,
    { turn: string | undefined; holdUntil: number; pid?: number }
  >()
  private readonly settled = new BoundedMap<string, NativeChatBackgroundTaskBlock>({
    maxEntries: 128,
    maxBytes: 1024 * 1024,
    sizeOf: (block, key) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(block))
  })
  private readonly pendingRemovals: AgentChildWorkEvidence[] = []

  constructor(
    private readonly tools: Pick<AcpToolTimeline, 'join' | 'backgrounded'>,
    private readonly probeLocalPid?: AcpLocalPidProbe
  ) {}

  hasTask(taskId: string): boolean {
    return this.running.has(taskId) || this.settled.peek(taskId) !== undefined
  }

  isRunning(taskId: string, version?: number): boolean {
    return (
      this.running.has(taskId) &&
      (version === undefined || this.runningVersion.get(taskId) === version)
    )
  }

  /** Tasks still running, by the id their agent names them. */
  /** True when at least one background task is live in the active turn (excludes demoted daemons). */
  get hasLiveRunning(): boolean {
    for (const id of this.running.keys()) {
      if (!this.hidesFromChildWork(id)) {
        return true
      }
    }
    return false
  }

  get runningIds(): string[] {
    return [...this.running.keys()]
  }

  /** Running tasks pinned from receipts that settle when an unconfirmed reactive wake ends. */
  get wakePinnedIds(): string[] {
    return [...this.wakePinned.keys()].filter((id) => this.running.has(id))
  }

  /** Wake-pinned tasks not confirmed still running during `turn`. */
  wakePinnedUnconfirmed(turn: string): string[] {
    return [...this.wakePinned.entries()]
      .filter(([id, entry]) => this.running.has(id) && entry.turn !== turn)
      .map(([id]) => id)
  }

  /** Wake-pinned tasks whose observed-local OS process has since exited. */
  wakePinnedExited(): string[] {
    if (!this.probeLocalPid || this.wakePinned.size === 0) {
      return []
    }
    const exited: string[] = []
    for (const [id, entry] of this.wakePinned) {
      if (
        this.running.has(id) &&
        entry.pid !== undefined &&
        this.probeLocalPid(entry.pid) === 'exited'
      ) {
        exited.push(id)
      }
    }
    return exited
  }

  /** Renew bounded holds while the chat itself stays active so quiet time counts from last turn. */
  touchWakePinned(at: number): void {
    const next = at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
    for (const [id, entry] of this.wakePinned) {
      if (this.running.has(id) && next > entry.holdUntil) {
        entry.holdUntil = next
      }
    }
    this.tools.backgrounded.touchRunningHolds(at)
  }

  /** Settle wake-pinned tasks whose bounded hold elapsed without poll or reactive wake. */
  expireWakePinned(at: number, thread: string): ProviderTimelineEvent[] {
    if (this.wakePinned.size === 0) {
      return []
    }
    const expired: AcpBackgroundTaskUpdate[] = []
    for (const [taskId, entry] of this.wakePinned) {
      if (this.running.has(taskId) && at >= entry.holdUntil) {
        expired.push({ taskId, state: 'unverifiable', settledAt: at })
      }
    }
    if (expired.length === 0) {
      return []
    }
    for (const settled of expired) {
      this.tools.backgrounded.settleExternal(settled)
    }
    return this.translate(expired, { thread }, at)
  }

  clear(): void {
    this.running.clear()
    this.runningVersion.clear()
    this.wakePinned.clear()
    this.settled.clear()
    this.pendingRemovals.length = 0
  }

  /** Tasks inferred at turn end (or demoted once idle) stay out of live child work. */
  hidesFromChildWork(taskId: string): boolean {
    return this.tools.backgrounded.hidesFromChildWork(taskId)
  }

  /** Queue live-dock removals for in-turn tasks whose turn ended while they keep running. */
  removeLive(taskIds: readonly string[], observedAt: number): void {
    this.pendingRemovals.push(...acpBackgroundTaskRemovedEvidence(taskIds, observedAt))
  }

  drainRemovals(): AgentChildWorkEvidence[] {
    return this.pendingRemovals.splice(0)
  }

  /** A task an earlier app saw start, as it saved it, still running; one Orca made of a call ends
   *  with that call again. Returns its update for the live work view; no row is written. */
  restate(
    block: NativeChatBackgroundTaskBlock,
    thread: string,
    wakePinned = false,
    at = Date.now()
  ): ProviderTimelineEvent | null {
    if (this.running.has(block.taskId) || isSettledBackgroundTaskState(block.state)) {
      return null
    }
    this.running.set(block.taskId, block)
    this.runningVersion.set(block.taskId, ++this.nextRunVersion)
    if (wakePinned) {
      this.wakePinned.set(block.taskId, {
        turn: undefined,
        holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
      })
    }
    this.tools.backgrounded.restate(block, wakePinned, at)
    return this.event(block, { thread })
  }

  /** Build the provisional `unverifiable` payload without mutating running/hold state before journal commit. */
  planReconcile(taskId: string, at?: number) {
    const previous = this.running.get(taskId)
    const version = this.runningVersion.get(taskId)
    if (!previous || version === undefined) {
      return null
    }
    const block: NativeChatBackgroundTaskBlock = {
      ...previous,
      taskId,
      state: 'unverifiable',
      summary: '',
      error: '',
      ...(at === undefined ? {} : { settledAt: at })
    }
    return { body: backgroundTaskJournalBody(block), version, kind: block.kind }
  }

  /** Apply a planned provisional settlement once its journal write commits; false if settled or reused. */
  commitReconcile(taskId: string, thread: string, version: number, at?: number): boolean {
    if (!this.isRunning(taskId, version)) {
      return false
    }
    return this.reconcile(taskId, thread, at).length > 0
  }

  reconcile(taskId: string, thread: string, at?: number): ProviderTimelineEvent[] {
    this.tools.backgrounded.releaseUnverifiableHold(taskId)
    const update: AcpBackgroundTaskUpdate = {
      taskId,
      state: 'unverifiable',
      summary: '',
      error: '',
      ...(at === undefined ? {} : { settledAt: at })
    }
    this.tools.backgrounded.settleExternal(update)
    return this.translate([update], { thread }, at)
  }

  /** Translate a handed-off call's task update plus any independent shell metadata it carried. */
  translateBackgrounded(
    backgrounded: AcpBackgroundTaskUpdate,
    update: ToolCallUpdate,
    dialect: Pick<AcpDialect, 'toolBackgroundTasks'>,
    join: ProviderTimelineJoin,
    at: number
  ): ProviderTimelineEvent[] {
    const tool = {
      kind: 'tool-call' as const,
      name: 'tool',
      input: undefined,
      state: 'completed' as const
    }
    const extra =
      backgrounded.state !== 'working'
        ? (dialect.toolBackgroundTasks?.(update, tool, at) ?? []).filter((t) => {
            const target = this.tools.backgrounded.alias(t.taskId) ?? t.taskId
            return target !== backgrounded.taskId && this.hasTask(target)
          })
        : []
    return this.translate([backgrounded, ...extra], join, at)
  }

  translate(
    updates: AcpBackgroundTaskUpdate[],
    join: ProviderTimelineJoin,
    at = Date.now()
  ): ProviderTimelineEvent[] {
    return updates.flatMap((update) => {
      const { fallbackLabel, fallbackKind, knownOnly, wakePinned, pid, ...fields } = update
      const aliased = this.tools.backgrounded.alias(update.taskId)
      const taskId = aliased ?? update.taskId
      const previous = this.running.get(taskId) ?? this.settled.get(taskId)
      if (knownOnly && !this.running.has(taskId) && previous?.state !== 'unverifiable') {
        return []
      }
      if (
        previous &&
        previous.state !== update.state &&
        !canReplaceBackgroundTaskState(previous.state, update.state)
      ) {
        return []
      }
      const settled = isSettledBackgroundTaskState(update.state)
      const keepOrigin = !settled && wakePinned === true && this.running.has(taskId)
      const block: NativeChatBackgroundTaskBlock = {
        type: 'background-task',
        ...previous,
        ...fields,
        taskId,
        ...(keepOrigin && previous?.parentToolUseId !== undefined
          ? { parentToolUseId: previous.parentToolUseId }
          : {}),
        ...(keepOrigin && previous?.startedAt !== undefined
          ? { startedAt: previous.startedAt }
          : {}),
        kind: update.kind ?? previous?.kind ?? fallbackKind ?? 'unknown',
        label: update.label ?? previous?.label ?? fallbackLabel ?? taskId,
        state: update.state
      }
      if (settled) {
        this.running.delete(block.taskId)
        this.runningVersion.delete(block.taskId)
        this.wakePinned.delete(block.taskId)
        this.settled.set(block.taskId, block)
        if (aliased !== undefined) {
          this.tools.backgrounded.settleExternal({ ...fields, taskId })
        }
      } else {
        this.settled.delete(block.taskId)
        if (wakePinned) {
          const existingPid = this.wakePinned.get(block.taskId)?.pid
          const trackedPid = this.resolveTrackedLocalPid(pid, existingPid)
          this.wakePinned.set(block.taskId, {
            turn: join.turn,
            holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS,
            ...(trackedPid === undefined ? {} : { pid: trackedPid })
          })
        }
        if (!this.running.has(block.taskId)) {
          this.runningVersion.set(block.taskId, ++this.nextRunVersion)
        }
        this.running.set(block.taskId, block)
      }
      return [this.event(block, join)]
    })
  }

  private resolveTrackedLocalPid(
    pid: number | undefined,
    existingPid: number | undefined
  ): number | undefined {
    if (!this.probeLocalPid) {
      return undefined
    }
    if (pid === undefined) {
      return existingPid
    }
    if (pid === existingPid) {
      return pid
    }
    // Only track PIDs observed alive locally so remote/sandbox PIDs cannot trigger false ESRCH exits.
    return this.probeLocalPid(pid) === 'alive' ? pid : undefined
  }

  private event(
    block: NativeChatBackgroundTaskBlock,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent {
    const parent = block.parentToolUseId ? this.tools.join(block.parentToolUseId) : {}
    return {
      type: 'item.update',
      item: `background-task:${block.taskId}`,
      body: backgroundTaskJournalBody(block),
      join: { ...join, ...parent }
    }
  }
}

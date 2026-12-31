import { BoundedMap } from '#shared/collections/bounded-map'
import {
  backgroundTaskJournalBody,
  canReplaceBackgroundTaskState,
  isSettledBackgroundTaskState
} from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AcpBackgroundTaskUpdate, AcpDialect } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { acpBackgroundTaskRemovedEvidence } from './acp-background-task-child-work'
import {
  applyEarlySettlementToLaunchBlock,
  buildTranslatedTaskBlock,
  EARLY_SETTLEMENT_BOUNDS,
  mergePendingEarlyUpdate,
  type PendingEarlySettlement
} from './acp-background-task-early-settlement'
import { UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS } from './acp-tool-background-handoff'
import type { AcpToolTimeline } from './acp-tool-timeline'
import type { AcpLocalPidProbe } from './acp-local-pid-probe'

export type { AcpLocalPidProbe, AcpLocalPidProbeResult } from './acp-local-pid-probe'

type RetainedBackgroundTask = { block: NativeChatBackgroundTaskBlock; thread: string | undefined }

const RETAINED_TASK_BOUNDS = {
  maxEntries: 128,
  maxBytes: 1024 * 1024,
  sizeOf: ({ block, thread = '' }: RetainedBackgroundTask, key: string): number =>
    Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(block)) + Buffer.byteLength(thread)
}

/** Retain running snapshots and bounded settled labels; the assembler owns durable placement. */
export class AcpBackgroundTaskTimeline {
  private readonly running = new Map<string, NativeChatBackgroundTaskBlock>()
  /** Tasks pinned from receipts without completion notices: taskId -> last confirming turn and bounded hold. */
  private readonly wakePinned = new Map<
    string,
    { turn: string | undefined; holdUntil: number; pid?: number }
  >()
  private readonly settled = new BoundedMap<string, RetainedBackgroundTask>({
    ...RETAINED_TASK_BOUNDS,
    onEvict: (task, taskId) => {
      if (task.block.state === 'unverifiable') {
        this.expired.set(taskId, task)
      }
    }
  })
  /** Unverifiable rows carried from a restart or evicted from `settled`: receipt identity, never live state. */
  private readonly expired = new BoundedMap<string, RetainedBackgroundTask>(RETAINED_TASK_BOUNDS)
  /** Known-only settlements observed before their launch receipt arrives (e.g., fast DSH jobs in session.jsonl). */
  private readonly earlySettled = new BoundedMap<string, PendingEarlySettlement>(
    EARLY_SETTLEMENT_BOUNDS
  )
  /** Tasks restated from saved journal rows across a daemon-kept restart. */
  private readonly carried = new Set<string>()
  private readonly pendingRemovals: AgentChildWorkEvidence[] = []

  constructor(
    private readonly tools: Pick<AcpToolTimeline, 'join' | 'backgrounded'>,
    private readonly probeLocalPid?: AcpLocalPidProbe
  ) {}

  hasTask(taskId: string): boolean {
    return this.running.has(taskId) || this.settled.has(taskId) || this.expired.has(taskId)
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

  /** Running tasks carried over from a previous Orca run via `restate()`. */
  get carriedRunningIds(): string[] {
    return [...this.carried].filter((id) => this.running.has(id))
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

  /** Settle wake-pinned tasks whose local process exited or whose bounded hold elapsed without poll or reactive wake. */
  expireWakePinned(at: number, thread: string): ProviderTimelineEvent[] {
    if (this.wakePinned.size === 0) {
      return []
    }
    const exited = this.wakePinnedExited()
    const expired: AcpBackgroundTaskUpdate[] = []
    for (const [taskId, entry] of this.wakePinned) {
      if (this.running.has(taskId) && (at >= entry.holdUntil || exited.includes(taskId))) {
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
    this.wakePinned.clear()
    this.settled.clear()
    this.expired.clear()
    this.earlySettled.clear()
    this.carried.clear()
    this.pendingRemovals.length = 0
  }

  /** Tasks inferred at turn end (or demoted once idle) stay out of live child work. */
  hidesFromChildWork(taskId: string): boolean {
    return this.tools.backgrounded.hidesFromChildWork(taskId)
  }

  private *liveCommands(): Generator<[string, number]> {
    for (const [taskId, block] of this.running) {
      if (
        block.kind === 'command' &&
        block.startedAt !== undefined &&
        this.tools.backgrounded.has(taskId) &&
        !this.hidesFromChildWork(taskId)
      ) {
        yield [taskId, block.startedAt]
      }
    }
  }

  get hasLiveCommand(): boolean {
    for (const [taskId, block] of this.running) {
      if (block.kind === 'command' && !this.hidesFromChildWork(taskId)) {
        return true
      }
    }
    return false
  }

  /** A delayed stop notice must leave newer commands and detached daemons alone. */
  stopLiveCommands(thread: string, stoppedAt: number, at: number): ProviderTimelineEvent[] {
    const updates: AcpBackgroundTaskUpdate[] = []
    for (const [taskId, startedAt] of this.liveCommands()) {
      if (startedAt >= stoppedAt) {
        continue
      }
      const stopped: AcpBackgroundTaskUpdate = {
        taskId,
        state: 'idle',
        settledAt: at,
        knownOnly: true
      }
      this.tools.backgrounded.settleExternal(stopped)
      updates.push(stopped)
    }
    return this.translate(updates, { thread }, at)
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
    at = Date.now(),
    liveInTurn = wakePinned
  ): ProviderTimelineEvent | null {
    if (this.running.has(block.taskId)) {
      return null
    }
    if (isSettledBackgroundTaskState(block.state)) {
      // An expired shell keeps its row identity so a late knownOnly receipt can settle it.
      if (
        block.state === 'unverifiable' &&
        !this.settled.has(block.taskId) &&
        !this.expired.has(block.taskId)
      ) {
        this.expired.set(block.taskId, { block, thread })
      }
      return null
    }
    this.expired.delete(block.taskId)
    this.running.set(block.taskId, block)
    this.carried.add(block.taskId)
    if (wakePinned) {
      this.wakePinned.set(block.taskId, {
        turn: undefined,
        holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
      })
    }
    this.tools.backgrounded.restate(block, liveInTurn, at)
    return this.event(block, { thread })
  }

  reconcile(taskId: string, thread: string): ProviderTimelineEvent[] {
    this.tools.backgrounded.releaseUnverifiableHold(taskId)
    return this.translate([{ taskId, state: 'unverifiable', summary: '', error: '' }], { thread })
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
      const { knownOnly, wakePinned, pid } = update
      const aliased = this.tools.backgrounded.alias(update.taskId)
      const taskId = aliased ?? update.taskId
      const wasRunning = this.running.has(taskId)
      const expired =
        knownOnly && !wasRunning && !this.settled.has(taskId) ? this.expired.get(taskId) : undefined
      if (expired && expired.thread !== join.thread) {
        return []
      }
      const previous = this.running.get(taskId) ?? this.settled.get(taskId)?.block ?? expired?.block
      if (knownOnly && !wasRunning && previous?.state !== 'unverifiable') {
        if (!previous && isSettledBackgroundTaskState(update.state)) {
          this.retainEarlySettlement(taskId, update, join.thread)
        }
        return []
      }
      if (
        previous &&
        previous.state !== update.state &&
        !canReplaceBackgroundTaskState(previous.state, update.state)
      ) {
        return []
      }
      let block = buildTranslatedTaskBlock(
        update,
        taskId,
        previous,
        this.expired.peek(taskId)?.block.label,
        wasRunning
      )
      const early = !knownOnly ? this.takeEarlySettlement(taskId, join.thread) : undefined
      if (early && (!isSettledBackgroundTaskState(block.state) || block.state === 'unverifiable')) {
        block = applyEarlySettlementToLaunchBlock(block, early)
      }
      this.commitTranslatedBlock(block, aliased, wakePinned, pid, join, at, update)
      return [this.event(block, join)]
    })
  }

  private commitTranslatedBlock(
    block: NativeChatBackgroundTaskBlock,
    aliased: string | undefined,
    wakePinned: boolean | undefined,
    pid: number | undefined,
    join: ProviderTimelineJoin,
    at: number,
    update: AcpBackgroundTaskUpdate
  ): void {
    if (isSettledBackgroundTaskState(block.state)) {
      this.running.delete(block.taskId)
      this.carried.delete(block.taskId)
      this.wakePinned.delete(block.taskId)
      this.expired.delete(block.taskId)
      this.settled.set(block.taskId, { block, thread: join.thread })
      if (aliased !== undefined) {
        const {
          fallbackLabel: _fl,
          fallbackKind: _fk,
          knownOnly: _ko,
          wakePinned: _wp,
          pid: _p,
          ...fields
        } = update
        this.tools.backgrounded.settleExternal({ ...fields, taskId: block.taskId }, true)
      }
      return
    }
    this.settled.delete(block.taskId)
    this.expired.delete(block.taskId)
    if (wakePinned) {
      const existingPid = this.wakePinned.get(block.taskId)?.pid
      const trackedPid = this.resolveTrackedLocalPid(pid, existingPid)
      this.wakePinned.set(block.taskId, {
        turn: join.turn,
        holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS,
        ...(trackedPid === undefined ? {} : { pid: trackedPid })
      })
    }
    this.running.set(block.taskId, block)
  }

  private retainEarlySettlement(
    taskId: string,
    update: AcpBackgroundTaskUpdate,
    thread: string | undefined
  ): void {
    const existing = this.earlySettled.get(taskId)
    const merged =
      existing && existing.thread === thread
        ? mergePendingEarlyUpdate(existing.update, update)
        : update
    this.earlySettled.set(taskId, { update: merged, thread })
  }

  private takeEarlySettlement(
    taskId: string,
    thread: string | undefined
  ): AcpBackgroundTaskUpdate | undefined {
    const existing = this.earlySettled.get(taskId)
    if (!existing || existing.thread !== thread) {
      return undefined
    }
    this.earlySettled.delete(taskId)
    return existing.update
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

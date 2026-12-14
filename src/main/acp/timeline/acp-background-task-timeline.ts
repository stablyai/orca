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
import type { AcpToolTimeline } from './acp-tool-timeline'

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH'
  }
}

/** Retain running snapshots and bounded settled labels; the assembler owns durable placement. */
export class AcpBackgroundTaskTimeline {
  private readonly running = new Map<string, NativeChatBackgroundTaskBlock>()
  /** Tasks pinned from receipts without completion notices: taskId -> last turn confirming it. */
  private readonly wakePinned = new Map<string, string | undefined>()
  private readonly wakePinnedPids = new Map<string, number>()
  private readonly settled = new BoundedMap<string, NativeChatBackgroundTaskBlock>({
    maxEntries: 128,
    maxBytes: 1024 * 1024,
    sizeOf: (block, key) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(block))
  })
  private readonly pendingRemovals: AgentChildWorkEvidence[] = []

  constructor(
    private readonly tools: Pick<AcpToolTimeline, 'join' | 'backgrounded'>,
    private readonly isPidAlive: (pid: number) => boolean = defaultIsPidAlive
  ) {}

  hasTask(taskId: string): boolean {
    return this.running.has(taskId) || this.settled.peek(taskId) !== undefined
  }

  /** Tasks still running, by the id their agent names them. */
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
      .filter(([id, confirmedTurn]) => this.running.has(id) && confirmedTurn !== turn)
      .map(([id]) => id)
  }

  /** Wake-pinned tasks confirmed in `turn` whose tracked OS process has already exited. */
  wakePinnedExited(turn: string): string[] {
    return [...this.wakePinned.entries()]
      .filter(([id, confirmedTurn]) => {
        if (!this.running.has(id) || confirmedTurn !== turn) {
          return false
        }
        const pid = this.wakePinnedPids.get(id)
        return pid !== undefined && !this.isPidAlive(pid)
      })
      .map(([id]) => id)
  }

  clear(): void {
    this.running.clear()
    this.wakePinned.clear()
    this.wakePinnedPids.clear()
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
    wakePinned = false
  ): ProviderTimelineEvent | null {
    if (this.running.has(block.taskId) || isSettledBackgroundTaskState(block.state)) {
      return null
    }
    this.running.set(block.taskId, block)
    if (wakePinned) {
      this.wakePinned.set(block.taskId, undefined)
    }
    this.tools.backgrounded.restate(block, wakePinned)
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
    return this.translate([backgrounded, ...extra], join)
  }

  translate(
    updates: AcpBackgroundTaskUpdate[],
    join: ProviderTimelineJoin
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
        this.wakePinned.delete(block.taskId)
        this.wakePinnedPids.delete(block.taskId)
        this.settled.set(block.taskId, block)
        if (aliased !== undefined) {
          this.tools.backgrounded.settleExternal({ ...fields, taskId })
        }
      } else {
        this.settled.delete(block.taskId)
        if (wakePinned) {
          this.wakePinned.set(block.taskId, join.turn)
          if (pid !== undefined) {
            this.wakePinnedPids.set(block.taskId, pid)
          }
        }
        this.running.set(block.taskId, block)
      }
      return [this.event(block, join)]
    })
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

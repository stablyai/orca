import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  backgroundTaskJournalBody,
  isSettledBackgroundTaskState
} from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AcpBackgroundTaskUpdate } from '../acp-dialects/acp-dialect'
import { acpBackgroundTaskRemovedEvidence } from './acp-background-task-child-work'
import type { AcpToolTimeline } from './acp-tool-timeline'

/** Retain running snapshots and bounded settled labels; the assembler owns durable placement. */
export class AcpBackgroundTaskTimeline {
  private readonly running = new Map<string, NativeChatBackgroundTaskBlock>()
  private readonly settled = new BoundedMap<string, NativeChatBackgroundTaskBlock>({
    maxEntries: 128,
    maxBytes: 1024 * 1024,
    sizeOf: (block, key) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(block))
  })
  private readonly pendingRemovals: AgentChildWorkEvidence[] = []

  constructor(
    private readonly tools: Pick<
      AcpToolTimeline,
      'join' | 'restateBackgrounded' | 'hidesBackgroundTaskFromChildWork' | 'backgrounded'
    >
  ) {}

  /** Tasks still running, by the id their agent names them. */
  get runningIds(): string[] {
    return [...this.running.keys()]
  }

  /** Tasks inferred at turn end (or demoted once idle) stay out of live child work. */
  hidesFromChildWork(taskId: string): boolean {
    return this.tools.hidesBackgroundTaskFromChildWork(taskId)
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
  restate(block: NativeChatBackgroundTaskBlock, thread: string): ProviderTimelineEvent | null {
    if (this.running.has(block.taskId) || isSettledBackgroundTaskState(block.state)) {
      return null
    }
    this.running.set(block.taskId, block)
    this.tools.restateBackgrounded(block)
    return this.event(block, { thread })
  }

  reconcile(taskId: string, thread: string): ProviderTimelineEvent[] {
    this.tools.backgrounded.releaseUnverifiableHold(taskId)
    return this.translate([{ taskId, state: 'unverifiable', summary: '', error: '' }], { thread })
  }

  translate(
    updates: AcpBackgroundTaskUpdate[],
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    return updates.map((update) => {
      const { fallbackLabel, fallbackKind, ...fields } = update
      const previous = this.running.get(update.taskId) ?? this.settled.get(update.taskId)
      const block: NativeChatBackgroundTaskBlock = {
        type: 'background-task',
        ...previous,
        ...fields,
        kind: update.kind ?? previous?.kind ?? fallbackKind ?? 'unknown',
        label: update.label ?? previous?.label ?? fallbackLabel ?? update.taskId,
        state: update.state
      }
      if (isSettledBackgroundTaskState(block.state)) {
        this.running.delete(block.taskId)
        this.settled.set(block.taskId, block)
      } else {
        this.settled.delete(block.taskId)
        this.running.set(block.taskId, block)
      }
      return this.event(block, join)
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

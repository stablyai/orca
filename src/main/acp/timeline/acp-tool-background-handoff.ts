// Tracks ACP tool calls handed off to background tasks (either in-turn or at turn end).

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpBackgroundTaskUpdate, AcpDialect } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

const commandInputSchema = lazyZodSchema(() => z.looseObject({ command: z.string().trim().min(1) }))
const rawExitCodeSchema = lazyZodSchema(() => z.looseObject({ exitCode: z.number().int().safe() }))
const BACKGROUND_REPORT_MAX_CHARS = 500

type BackgroundedCall =
  | { state: 'running'; turn?: string; liveInTurn: boolean; label?: string }
  | { state: 'settled'; update: AcpBackgroundTaskUpdate; liveInTurn: boolean; label?: string }

export type AcpToolBackgroundOptions = {
  executeOnly?: boolean
  excludeCallId?: string
  liveInTurn?: boolean
  liveExecuteOnly?: boolean
  ownerTurn?: string
  at?: number
}

export class AcpToolBackgroundHandoff {
  // Kept after settlement: the row is still Orca's inference, and settled verdicts latch.
  private readonly entries = new BoundedMap<string, BackgroundedCall>({ maxEntries: 128 })

  /** Close a running call as launched and record its matching background task. */
  handoff(
    callId: string,
    body: AgentJournalToolCallItem,
    input: unknown,
    join: ProviderTimelineJoin,
    options?: { turn?: string; liveInTurn?: boolean; startedAt?: number }
  ): { event: ProviderTimelineEvent; task: AcpBackgroundTaskUpdate } {
    const liveInTurn = options?.liveInTurn === true
    const command = commandInputSchema.safeParse(input).data?.command
    this.entries.set(callId, {
      state: 'running',
      label: command ?? body.name,
      ...(liveInTurn && options?.turn !== undefined
        ? { turn: options.turn, liveInTurn: true }
        : { liveInTurn: false })
    })
    return {
      event: {
        type: 'item.close',
        item: `tool:${callId}`,
        body: { ...body, input, state: 'completed' },
        join: { ...join, scopeItems: [`tool:${callId}`] }
      },
      task: {
        taskId: callId,
        state: 'working',
        parentToolUseId: callId,
        fallbackLabel: command ?? body.name,
        fallbackKind: command ? 'command' : 'unknown',
        ...(options?.startedAt === undefined ? {} : { startedAt: options.startedAt })
      }
    }
  }

  /** A task an earlier app made of a call, still running: the call's updates report it again. */
  restate(task: { taskId: string; parentToolUseId?: string; label?: string }): void {
    if (task.parentToolUseId === task.taskId && !this.entries.has(task.taskId)) {
      this.entries.set(task.taskId, {
        state: 'running',
        liveInTurn: false,
        ...(task.label ? { label: task.label } : {})
      })
    }
  }

  has(toolCallId: string): boolean {
    return this.entries.has(toolCallId)
  }

  /** The label the handoff derived from the call's input, for rows the call spawns later. */
  label(toolCallId: string): string | undefined {
    return this.entries.peek(toolCallId)?.label
  }

  /** Tasks inferred at turn end (or demoted once idle) stay out of live child work so they never pin an idle session busy. */
  hidesFromChildWork(taskId: string): boolean {
    const entry = this.entries.peek(taskId)
    return entry !== undefined && !entry.liveInTurn
  }

  /** A backgrounded call's later updates report its task instead of the closed call. */
  update(
    raw: ToolCallUpdate,
    dialect: AcpDialect,
    at: number,
    readOutput: (update: ToolCallUpdate) => string | undefined
  ): AcpBackgroundTaskUpdate | undefined {
    const held = this.entries.get(raw.toolCallId)
    if (!held) {
      return undefined
    }
    if (held.state === 'settled' && held.update.state !== 'unverifiable') {
      return held.update
    }
    const normalized = dialect.normalizeToolUpdate?.(raw) ?? raw
    if (
      (normalized.status !== 'completed' && normalized.status !== 'failed') ||
      // A receipt the dialect knows still runs must not latch the settlement.
      (dialect.toolReceiptRunning?.(normalized) !== undefined &&
        dialect.toolReceiptRunning(normalized) !== false)
    ) {
      return held.state === 'settled'
        ? held.update
        : {
            taskId: normalized.toolCallId,
            state: 'working',
            // Rows the call spawns off a still-running receipt reuse its label.
            ...(held.label ? { fallbackLabel: held.label } : {})
          }
    }
    const exitCode = rawExitCodeSchema.safeParse(normalized.rawOutput).data?.exitCode
    const failed = normalized.status === 'failed' || (exitCode !== undefined && exitCode !== 0)
    const report = readOutput(normalized)?.trim().slice(-BACKGROUND_REPORT_MAX_CHARS)
    const settled: AcpBackgroundTaskUpdate = {
      taskId: normalized.toolCallId,
      state: failed ? 'blocked' : 'done',
      settledAt: at,
      ...(report ? (failed ? { error: report } : { summary: report }) : {})
    }
    // An unverifiable task already left live child work; only in-turn running tasks still own a live row.
    const liveInTurn = held.state === 'running' && held.liveInTurn
    this.entries.set(normalized.toolCallId, { state: 'settled', update: settled, liveInTurn })
    return settled
  }

  /** Settle in-turn background tasks that did not report before an abnormal or cancelled turn end. */
  settleInTurn(
    turn: string,
    state: 'idle' | 'unverifiable',
    at: number
  ): AcpBackgroundTaskUpdate[] {
    const updates: AcpBackgroundTaskUpdate[] = []
    for (const [taskId, entry] of this.entries.entries()) {
      if (entry.state !== 'running' || !entry.liveInTurn || entry.turn !== turn) {
        continue
      }
      const update: AcpBackgroundTaskUpdate = {
        taskId,
        state,
        settledAt: at,
        summary: '',
        error: ''
      }
      this.entries.set(taskId, { state: 'settled', update, liveInTurn: true })
      updates.push(update)
    }
    return updates
  }

  /** Keep live-dock ownership across a concurrent steer when the next turn opens immediately. */
  transferInTurn(fromTurn: string, toTurn: string): void {
    for (const [taskId, entry] of this.entries.entries()) {
      if (entry.state !== 'running' || !entry.liveInTurn || entry.turn !== fromTurn) {
        continue
      }
      this.entries.set(taskId, { state: 'running', turn: toTurn, liveInTurn: true })
    }
  }

  /** Drop live-dock visibility when a normal turn ends with an in-turn task still running (e.g. daemon). */
  demoteInTurn(turn: string): string[] {
    const demoted: string[] = []
    for (const [taskId, entry] of this.entries.entries()) {
      if (entry.state !== 'running' || !entry.liveInTurn || entry.turn !== turn) {
        continue
      }
      this.entries.set(taskId, { state: 'running', liveInTurn: false })
      demoted.push(taskId)
    }
    return demoted
  }

  clear(): void {
    this.entries.clear()
  }
}

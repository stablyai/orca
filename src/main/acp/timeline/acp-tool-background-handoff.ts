// Tracks ACP tool calls handed off to background tasks (either in-turn or at turn end).

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { sliceTailAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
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
  | { state: 'running'; turn?: string; liveInTurn: boolean; call?: AgentJournalToolCallItem }
  | {
      state: 'settled'
      update: AcpBackgroundTaskUpdate
      liveInTurn: boolean
      call?: AgentJournalToolCallItem
    }

export type AcpToolBackgroundOptions = {
  executeOnly?: boolean
  excludeCallId?: string
  liveInTurn?: boolean
  liveExecuteOnly?: boolean
  ownerTurn?: string
  at?: number
}

export type AcpBackgroundTaskUpdateResult = {
  task: AcpBackgroundTaskUpdate
  /** True only when this update transitions the handoff into a new terminal settlement. */
  settled: boolean
  call?: AgentJournalToolCallItem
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
    const retainedCall: AgentJournalToolCallItem = { ...body, input, output: undefined }
    this.entries.set(callId, {
      state: 'running',
      call: retainedCall,
      ...(liveInTurn && options?.turn !== undefined
        ? { turn: options.turn, liveInTurn: true }
        : { liveInTurn: false })
    })
    const command = commandInputSchema.safeParse(input).data?.command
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
  restate(task: { taskId: string; parentToolUseId?: string }): void {
    if (task.parentToolUseId === task.taskId && !this.entries.has(task.taskId)) {
      this.entries.set(task.taskId, { state: 'running', liveInTurn: false })
    }
  }

  has(toolCallId: string): boolean {
    return this.entries.has(toolCallId)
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
    return this.updateWithOutcome(raw, dialect, at, readOutput)?.task
  }

  /** Report a backgrounded call's task and whether this update accepted a new terminal settlement. */
  updateWithOutcome(
    raw: ToolCallUpdate,
    dialect: AcpDialect,
    at: number,
    readOutput: (update: ToolCallUpdate) => string | undefined
  ): AcpBackgroundTaskUpdateResult | undefined {
    const held = this.entries.get(raw.toolCallId)
    if (!held) {
      return undefined
    }
    if (held.state === 'settled' && held.update.state !== 'unverifiable') {
      return { task: held.update, settled: false }
    }
    const normalized = dialect.normalizeToolUpdate?.(raw) ?? raw
    if (normalized.status !== 'completed' && normalized.status !== 'failed') {
      return {
        task:
          held.state === 'settled'
            ? held.update
            : { taskId: normalized.toolCallId, state: 'working' },
        settled: false
      }
    }
    const exitCode = rawExitCodeSchema.safeParse(normalized.rawOutput).data?.exitCode
    const failed = normalized.status === 'failed' || (exitCode !== undefined && exitCode !== 0)
    const report = outputTail(readOutput(normalized)?.trim())
    const settled: AcpBackgroundTaskUpdate = {
      taskId: normalized.toolCallId,
      state: failed ? 'blocked' : 'done',
      settledAt: at,
      ...(report ? (failed ? { error: report } : { summary: report }) : {})
    }
    // An unverifiable task already left live child work; only in-turn running tasks still own a live row.
    const liveInTurn = held.state === 'running' && held.liveInTurn
    const settledCall: AgentJournalToolCallItem | undefined = held.call
      ? {
          ...held.call,
          state: failed ? 'failed' : 'completed',
          ...(exitCode === undefined ? {} : { exitCode })
        }
      : undefined
    this.entries.set(normalized.toolCallId, {
      state: 'settled',
      update: settled,
      liveInTurn
    })
    return {
      task: settled,
      settled: true,
      ...(settledCall ? { call: settledCall } : {})
    }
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
      this.entries.set(taskId, {
        state: 'settled',
        update,
        liveInTurn: true,
        ...(entry.call ? { call: entry.call } : {})
      })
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
      this.entries.set(taskId, {
        state: 'running',
        turn: toTurn,
        liveInTurn: true,
        ...(entry.call ? { call: entry.call } : {})
      })
    }
  }

  /** Drop live-dock visibility when a normal turn ends with an in-turn task still running (e.g. daemon). */
  demoteInTurn(turn: string): string[] {
    const demoted: string[] = []
    for (const [taskId, entry] of this.entries.entries()) {
      if (entry.state !== 'running' || !entry.liveInTurn || entry.turn !== turn) {
        continue
      }
      this.entries.set(taskId, {
        state: 'running',
        liveInTurn: false,
        ...(entry.call ? { call: entry.call } : {})
      })
      demoted.push(taskId)
    }
    return demoted
  }

  clear(): void {
    this.entries.clear()
  }
}

/** The output's end, which usually holds the result or error, led by an ellipsis when earlier output was cut. */
function outputTail(output: string | undefined): string | undefined {
  if (output === undefined || output.length <= BACKGROUND_REPORT_MAX_CHARS) {
    return output
  }
  // Escaped: the orcad server bundle must stay ASCII.
  return `\u2026${sliceTailAtCodeUnitLimit(output, BACKGROUND_REPORT_MAX_CHARS - 1)}`
}

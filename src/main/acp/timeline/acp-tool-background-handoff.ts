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
// Unverifiable entries come from failed turns that may never report a terminal status; bound their
// idle hold so an abandoned call cannot pin an idle session forever.
const UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS = 60 * 60_000

type ActiveBackgroundedCall =
  | { state: 'running'; turn?: string; liveInTurn: boolean }
  | {
      state: 'unverifiable'
      update: AcpBackgroundTaskUpdate
      liveInTurn: boolean
      holdUntil: number
    }

type SettledBackgroundedCall = {
  state: 'settled'
  update: AcpBackgroundTaskUpdate
  liveInTurn: boolean
}

export type AcpToolBackgroundOptions = {
  executeOnly?: boolean
  include?: (call: { name: string }) => boolean
  excludeCallId?: string
  liveInTurn?: boolean
  liveExecuteOnly?: boolean
  unverifiable?: boolean
  ownerTurn?: string
  at?: number
}

export class AcpToolBackgroundHandoff {
  // Active and unverifiable entries stay unbounded and separate from settled history,
  // matching AcpBackgroundTaskTimeline.running, so settled churn never evicts live work.
  private readonly active = new Map<string, ActiveBackgroundedCall>()
  // Kept after settlement: the row is still Orca's inference, and settled verdicts latch.
  private readonly settled = new BoundedMap<string, SettledBackgroundedCall>({ maxEntries: 128 })
  /** Maps external background ids (e.g. OpenCode shellID) to handed-off call ids; active never evict. */
  private readonly aliases = new Map<string, string>()
  private readonly settledAliases = new BoundedMap<string, string>({ maxEntries: 128 })
  // Unverifiable aliases mirror the timeline's 128 settled + 512 provisional block retention.
  private readonly provisionalAliases = new BoundedMap<string, string>({ maxEntries: 640 })

  /** Close a running call as launched and record its matching background task. */
  handoff(
    callId: string,
    body: AgentJournalToolCallItem,
    input: unknown,
    join: ProviderTimelineJoin,
    options?: {
      turn?: string
      liveInTurn?: boolean
      unverifiable?: boolean
      startedAt?: number
      at?: number
    }
  ): { event: ProviderTimelineEvent; task: AcpBackgroundTaskUpdate } {
    const command = commandInputSchema.safeParse(input).data?.command
    const fallbackKind: 'command' | 'unknown' = command ? 'command' : 'unknown'
    const baseTask = {
      taskId: callId,
      parentToolUseId: callId,
      fallbackLabel: command ?? body.name,
      fallbackKind,
      ...(options?.startedAt === undefined ? {} : { startedAt: options.startedAt })
    }
    const event: ProviderTimelineEvent = {
      type: 'item.close',
      item: `tool:${callId}`,
      body: { ...body, input, state: 'completed' },
      join: { ...join, scopeItems: [`tool:${callId}`] }
    }
    if (options?.unverifiable === true) {
      const now = options.at ?? Date.now()
      this.pruneExpiredUnverified(now)
      const task: AcpBackgroundTaskUpdate = {
        ...baseTask,
        state: 'unverifiable',
        ...(options.at === undefined ? {} : { settledAt: options.at }),
        summary: '',
        error: ''
      }
      this.active.set(callId, {
        state: 'unverifiable',
        update: task,
        liveInTurn: false,
        holdUntil: now + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
      })
      return { event, task }
    }
    const liveInTurn = options?.liveInTurn === true
    this.active.set(callId, {
      state: 'running',
      ...(liveInTurn && options?.turn !== undefined
        ? { turn: options.turn, liveInTurn: true }
        : { liveInTurn: false })
    })
    return { event, task: { ...baseTask, state: 'working' } }
  }

  /** A task an earlier app made of a call, still running: the call's updates report it again. */
  restate(task: { taskId: string; parentToolUseId?: string }, liveInTurn = false): void {
    if (
      task.parentToolUseId === task.taskId &&
      !this.active.has(task.taskId) &&
      !this.settled.has(task.taskId)
    ) {
      this.active.set(task.taskId, { state: 'running', liveInTurn })
    }
  }

  has(toolCallId: string): boolean {
    return this.active.has(toolCallId) || this.settled.has(toolCallId)
  }

  /** Calls left unverifiable by a non-cancel turn failure hold idle eviction for a bounded window. */
  hasUnverified(now = Date.now()): boolean {
    return this.pruneExpiredUnverified(now)
  }

  private retireAliases(taskId: string, provisional: boolean): void {
    const retained = provisional ? this.provisionalAliases : this.settledAliases
    const source = provisional ? this.settledAliases : this.provisionalAliases
    for (const [ext, target] of this.aliases) {
      if (target === taskId) {
        this.aliases.delete(ext)
        retained.set(ext, target)
      }
    }
    for (const [ext, target] of source.entries()) {
      if (target === taskId) {
        source.delete(ext)
        retained.set(ext, target)
      }
    }
  }

  private settleTask(taskId: string, update: AcpBackgroundTaskUpdate, liveInTurn: boolean): void {
    this.active.delete(taskId)
    this.retireAliases(taskId, update.state === 'unverifiable')
    this.settled.set(taskId, { state: 'settled', update, liveInTurn })
  }

  private pruneExpiredUnverified(now: number): boolean {
    let found = false
    for (const [taskId, entry] of this.active) {
      if (entry.state !== 'unverifiable') {
        continue
      }
      if (now < entry.holdUntil) {
        found = true
      } else {
        this.settleTask(taskId, entry.update, entry.liveInTurn)
      }
    }
    return found
  }

  /** Drop the idle hold on a reconciled entry while keeping it revisable on a late terminal update. */
  releaseUnverifiableHold(taskId: string): void {
    const entry = this.active.get(taskId)
    if (entry?.state === 'unverifiable') {
      this.settleTask(taskId, entry.update, entry.liveInTurn)
    }
  }

  alias = (externalId: string): string | undefined =>
    this.aliases.get(externalId) ??
    this.settledAliases.peek(externalId) ??
    this.provisionalAliases.get(externalId)

  /** Record external settlement (e.g. reactive wake or shell receipt) so late call frames stay consistent. */
  settleExternal(update: AcpBackgroundTaskUpdate, externalId?: string): void {
    const latched = this.settled.get(update.taskId)
    const active = this.active.get(update.taskId)
    // A retained provisional alias proves ownership after the settled record evicted.
    const provisionalHit =
      update.state !== 'unverifiable' &&
      externalId !== undefined &&
      this.provisionalAliases.peek(externalId) === update.taskId
    if (
      (!active && !latched && !provisionalHit) ||
      (latched && latched.update.state !== 'unverifiable') ||
      (update.state === 'unverifiable' && active?.state === 'unverifiable')
    ) {
      return
    }
    this.settleTask(update.taskId, update, false)
  }

  /** Tasks inferred at turn end (or demoted once idle) stay out of live child work so they never pin an idle session busy. */
  hidesFromChildWork(taskId: string): boolean {
    const entry = this.active.get(taskId) ?? this.settled.peek(taskId)
    return entry !== undefined && !entry.liveInTurn
  }

  /** A backgrounded call's later updates report its task instead of the closed call. */
  update(
    raw: ToolCallUpdate,
    dialect: AcpDialect,
    at: number,
    readOutput: (update: ToolCallUpdate) => string | undefined,
    isKnownTask?: (taskId: string) => boolean
  ): AcpBackgroundTaskUpdate | undefined {
    const latched = this.settled.get(raw.toolCallId)
    if (latched && latched.update.state !== 'unverifiable') {
      return latched.update
    }
    const held = this.active.get(raw.toolCallId)
    if (!held && !latched) {
      return undefined
    }
    const normalized = dialect.normalizeToolUpdate?.(raw) ?? raw
    const rawRunningId = dialect.toolReceiptRunning?.(normalized)
    const aliasedTo = rawRunningId ? this.alias(rawRunningId) : undefined
    const runningId =
      rawRunningId &&
      (aliasedTo === undefined || aliasedTo === normalized.toolCallId) &&
      !(rawRunningId !== normalized.toolCallId && isKnownTask?.(rawRunningId))
        ? rawRunningId
        : false
    if ((normalized.status !== 'completed' && normalized.status !== 'failed') || runningId) {
      if (latched && runningId) {
        return latched.update
      }
      if (runningId) {
        this.aliases.set(runningId, normalized.toolCallId)
        if (held?.state === 'running' && !held.liveInTurn) {
          this.active.set(normalized.toolCallId, { ...held, liveInTurn: true })
        }
      }
      if (held?.state === 'unverifiable') {
        held.holdUntil = at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
        return held.update
      }
      if (latched) {
        // Fresh progress proves a demoted unverifiable task is still alive: renew its bounded hold.
        this.settled.delete(normalized.toolCallId)
        this.pruneExpiredUnverified(at)
        this.active.set(normalized.toolCallId, {
          state: 'unverifiable',
          update: latched.update,
          liveInTurn: latched.liveInTurn,
          holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
        })
        return latched.update
      }
      return {
        taskId: normalized.toolCallId,
        state: 'working',
        ...(runningId ? { wakePinned: true as const } : {})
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
    this.settleTask(normalized.toolCallId, settled, held?.state === 'running' && held.liveInTurn)
    return settled
  }

  /** Settle in-turn background tasks that did not report before an abnormal or cancelled turn end. */
  settleInTurn(
    turn: string,
    state: 'idle' | 'unverifiable',
    at: number
  ): AcpBackgroundTaskUpdate[] {
    if (state === 'unverifiable') {
      this.pruneExpiredUnverified(at)
    }
    const updates: AcpBackgroundTaskUpdate[] = []
    for (const [taskId, entry] of this.active) {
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
      if (state === 'unverifiable') {
        this.active.set(taskId, {
          state: 'unverifiable',
          update,
          liveInTurn: true,
          holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
        })
      } else {
        this.settleTask(taskId, update, true)
      }
      updates.push(update)
    }
    return updates
  }

  /** Keep live-dock ownership across a concurrent steer when the next turn opens immediately. */
  transferInTurn(fromTurn: string, toTurn: string): void {
    for (const [taskId, entry] of this.active) {
      if (entry.state !== 'running' || !entry.liveInTurn || entry.turn !== fromTurn) {
        continue
      }
      this.active.set(taskId, { state: 'running', turn: toTurn, liveInTurn: true })
    }
  }

  /** Drop live-dock visibility when a normal turn ends with an in-turn task still running (e.g. daemon). */
  demoteInTurn(turn: string, at = Date.now()): string[] {
    this.pruneExpiredUnverified(at)
    const demoted: string[] = []
    for (const [taskId, entry] of this.active) {
      if (entry.state !== 'running' || !entry.liveInTurn || entry.turn !== turn) {
        continue
      }
      this.active.set(taskId, { state: 'running', liveInTurn: false })
      demoted.push(taskId)
    }
    return demoted
  }

  clear(): void {
    this.active.clear()
    this.settled.clear()
    this.aliases.clear()
    this.settledAliases.clear()
    this.provisionalAliases.clear()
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

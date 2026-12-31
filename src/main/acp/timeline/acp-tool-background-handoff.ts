// Tracks ACP tool calls handed off to background tasks (either in-turn or at turn end).

import { BoundedMap } from '#shared/collections/bounded-map'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AcpBackgroundTaskUpdate, AcpDialect } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { AcpBackgroundTaskAliases } from './acp-background-task-aliases'
import {
  parseBackgroundCommand,
  PendingAgentTaskKills,
  pruneExpiredUnverifiedHolds,
  settledBackgroundTaskUpdate,
  touchRunningBackgroundHolds,
  UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS,
  type ActiveBackgroundedCall,
  type SettledBackgroundedCall
} from './acp-tool-background-handoff-fields'

export { UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS }

export type AcpToolBackgroundOptions = {
  executeOnly?: boolean
  include?: (call: { name: string; execute?: boolean }) => boolean
  /** Calls it refuses close without a task. */
  detaches?: (call: { name: string }) => boolean
  liveInTurn?: boolean
  liveExecuteOnly?: boolean
  liveInclude?: (call: { name: string; execute?: boolean }) => boolean
  formatLabel?: (call: { name: string; input: unknown }) => string | undefined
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
  private readonly aliases = new AcpBackgroundTaskAliases()
  private readonly agentKills = new PendingAgentTaskKills()
  private awaitingCommandReport = false
  private awaitingScheduleReport = false
  private readonly reports = new Set<string>()

  reportCallIds = (): string[] => [...this.reports]

  /** Record the background task that continues a call closed as launched. */
  handoff(
    callId: string,
    body: AgentJournalToolCallItem,
    input: unknown,
    options?: {
      turn?: string
      liveInTurn?: boolean
      execute?: boolean
      unverifiable?: boolean
      startedAt?: number
      at?: number
      fallbackLabel?: string
    }
  ): AcpBackgroundTaskUpdate {
    const commandText = parseBackgroundCommand(input)
    const isCommand = options?.execute === true || commandText !== undefined
    const fallbackKind: 'command' | 'unknown' = isCommand ? 'command' : 'unknown'
    const baseTask = {
      taskId: callId,
      parentToolUseId: callId,
      fallbackLabel: commandText ?? options?.fallbackLabel ?? body.name,
      fallbackKind,
      ...(options?.startedAt === undefined ? {} : { startedAt: options.startedAt })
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
        holdUntil: now + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS,
        name: body.name,
        command: isCommand
      })
      return task
    }
    const liveInTurn = options?.liveInTurn === true
    const at = options?.at ?? Date.now()
    this.active.set(
      callId,
      liveInTurn && options?.turn !== undefined
        ? {
            state: 'running',
            turn: options.turn,
            name: body.name,
            command: isCommand,
            liveInTurn: true
          }
        : {
            state: 'running',
            name: body.name,
            command: isCommand,
            liveInTurn: false,
            holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
          }
    )
    return { ...baseTask, state: 'working' }
  }

  /** A task an earlier app made of a call, still running: the call's updates report it again. */
  restate(
    task: { taskId: string; parentToolUseId?: string; kind?: string; label?: string },
    liveInTurn = false,
    at = Date.now(),
    toolName?: string
  ): void {
    if (
      task.parentToolUseId === task.taskId &&
      !this.active.has(task.taskId) &&
      !this.settled.has(task.taskId)
    ) {
      const name = toolName ?? task.label
      const command = task.kind === undefined ? undefined : task.kind === 'command'
      this.active.set(
        task.taskId,
        liveInTurn
          ? {
              state: 'running',
              liveInTurn: true,
              ...(name === undefined ? {} : { name }),
              ...(command === undefined ? {} : { command })
            }
          : {
              state: 'running',
              ...(name === undefined ? {} : { name }),
              ...(command === undefined ? {} : { command }),
              liveInTurn: false,
              holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
            }
      )
    }
  }

  has = (toolCallId: string): boolean => this.active.has(toolCallId) || this.settled.has(toolCallId)

  isSyntheticIdleHoldActive(taskId: string, now = Date.now()): boolean {
    const entry = this.active.get(taskId)
    return entry?.state === 'running' && (entry.holdUntil === undefined || now < entry.holdUntil)
  }

  touchRunningHolds = (at: number): void => touchRunningBackgroundHolds(this.active, at)

  /** Calls left unverifiable by a non-cancel turn failure hold idle eviction for a bounded window. */
  hasUnverified(now = Date.now()): boolean {
    return this.pruneExpiredUnverified(now)
  }

  usageLimitWork(
    now: number,
    hold: AcpDialect['canOutliveFailedTurn'],
    scheduleHoldUntil?: number
  ) {
    const withinScheduleHold = now < (scheduleHoldUntil ?? Infinity)
    let command = this.awaitingCommandReport
    let schedule = withinScheduleHold && this.awaitingScheduleReport
    for (const entry of this.active.values()) {
      if (entry.state === 'unverifiable' && now >= entry.holdUntil) {
        continue
      }
      if (isCommandEntry(entry)) {
        command = true
        continue
      }
      if (withinScheduleHold && holdsSchedule(entry, hold)) {
        schedule = true
      }
    }
    return command || schedule ? { command, schedule } : undefined
  }

  private settleTask(taskId: string, update: AcpBackgroundTaskUpdate, liveInTurn: boolean): void {
    const previous = this.active.get(taskId) ?? this.settled.get(taskId)
    const name = previous?.name
    const command = previous?.command
    this.active.delete(taskId)
    this.aliases.retire(taskId, update.state === 'unverifiable')
    this.settled.set(taskId, {
      state: 'settled',
      update,
      liveInTurn,
      ...(name === undefined ? {} : { name }),
      ...(command === undefined ? {} : { command })
    })
  }

  private pruneExpiredUnverified(now: number): boolean {
    return pruneExpiredUnverifiedHolds(this.active, now, (taskId, entry) =>
      this.settleTask(taskId, entry.update, entry.liveInTurn)
    )
  }

  /** Drop the idle hold on a reconciled entry while keeping it revisable on a late terminal update. */
  releaseUnverifiableHold(taskId: string): void {
    const entry = this.active.get(taskId)
    if (entry?.state === 'unverifiable') {
      this.settleTask(taskId, entry.update, entry.liveInTurn)
    }
  }

  alias = (externalId: string): string | undefined => this.aliases.resolve(externalId)

  /** Record external settlement (e.g. reactive wake or shell receipt) so late call frames stay consistent. */
  settleExternal(update: AcpBackgroundTaskUpdate, aliased = false): void {
    const latched = this.settled.get(update.taskId)
    const active = this.active.get(update.taskId)
    if (
      (!active && !latched && !aliased) ||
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

  noteAgentKill = (): void => this.agentKills.note()

  endTurn(): void {
    this.agentKills.reset()
    this.awaitingCommandReport = false
    this.awaitingScheduleReport = false
    this.reports.clear()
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
    const running = held?.state === 'running'
    const normalized = dialect.normalizeToolUpdate?.(raw) ?? raw
    const rawRunning = dialect.toolReceiptRunning?.(normalized)
    const rawRunningId = rawRunning ? rawRunning.taskId : false
    const aliasedTo = rawRunningId ? this.alias(rawRunningId) : undefined
    const runningId =
      rawRunningId &&
      (aliasedTo === undefined || aliasedTo === normalized.toolCallId) &&
      !(rawRunningId !== normalized.toolCallId && isKnownTask?.(rawRunningId))
        ? rawRunningId
        : false
    const runningPid = runningId && rawRunning ? rawRunning.pid : undefined
    if (normalized.status === 'in_progress') {
      this.noteReport(held ?? latched, dialect, normalized.toolCallId, 'working')
    }
    if ((normalized.status !== 'completed' && normalized.status !== 'failed') || runningId) {
      if (latched && runningId) {
        return latched.update
      }
      if (runningId) {
        this.aliases.link(runningId, normalized.toolCallId)
        if (running && !held.liveInTurn) {
          const { holdUntil: _expired, ...rest } = held
          this.active.set(normalized.toolCallId, { ...rest, liveInTurn: true })
        }
      } else if (running && !held.liveInTurn) {
        held.holdUntil = at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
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
          holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS,
          ...(latched.name === undefined ? {} : { name: latched.name }),
          ...(latched.command === undefined ? {} : { command: latched.command })
        })
        return latched.update
      }
      return {
        taskId: normalized.toolCallId,
        state: 'working',
        ...(runningId ? { wakePinned: true as const } : {}),
        ...(runningPid === undefined ? {} : { pid: runningPid })
      }
    }
    let terminated = false
    const settled = settledBackgroundTaskUpdate(normalized, at, readOutput, (exitCode, output) => {
      terminated = dialect.agentTaskKill?.isTermination(normalized, exitCode, output) === true
      return this.agentKills.take(terminated)
    })
    if (held) {
      this.holdReport(held, dialect, settled.state, terminated)
    }
    this.noteReport(held ?? latched, dialect, normalized.toolCallId, settled.state, terminated)
    // An unverifiable task already left live child work; only in-turn running tasks still own a live row.
    this.settleTask(normalized.toolCallId, settled, running && held.liveInTurn)
    return settled
  }

  // Only active work can hold a switch. Late reports still need their origin.
  private holdReport(
    held: ActiveBackgroundedCall,
    dialect: AcpDialect,
    state: AcpBackgroundTaskUpdate['state'],
    terminated: boolean
  ) {
    if (isCommandEntry(held)) {
      this.awaitingCommandReport ||= !terminated
    } else if (state === 'done' && holdsSchedule(held, dialect.canOutliveFailedTurn)) {
      this.awaitingScheduleReport = true
    }
  }

  private noteReport(
    held: ActiveBackgroundedCall | SettledBackgroundedCall | undefined,
    dialect: AcpDialect,
    id: string,
    state: AcpBackgroundTaskUpdate['state'],
    terminated = false
  ) {
    if (!held || !dialect.inTurnBackgroundExecute) {
      return
    }
    if (
      isCommandEntry(held)
        ? state !== 'working' && !terminated
        : (state === 'done' || state === 'working') &&
          holdsSchedule(held, dialect.canOutliveFailedTurn)
    ) {
      this.reports.add(id)
    }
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
        const holdUntil = at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
        this.active.set(taskId, {
          state: 'unverifiable',
          update,
          liveInTurn: true,
          holdUntil,
          ...(entry.name === undefined ? {} : { name: entry.name }),
          ...(entry.command === undefined ? {} : { command: entry.command })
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
      this.active.set(taskId, { ...entry, turn: toTurn })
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
      this.active.set(taskId, {
        state: 'running',
        ...(entry.name === undefined ? {} : { name: entry.name }),
        command: isCommandEntry(entry),
        liveInTurn: false,
        holdUntil: at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
      })
      demoted.push(taskId)
    }
    return demoted
  }

  clear(): void {
    this.active.clear()
    this.settled.clear()
    this.aliases.clear()
    this.endTurn()
  }
}

function isCommandEntry(entry: ActiveBackgroundedCall | SettledBackgroundedCall): boolean {
  if (entry.command !== undefined) {
    return entry.command
  }
  return entry.state === 'running'
    ? entry.liveInTurn
    : entry.update.fallbackKind === 'command' || entry.liveInTurn
}

function entryName(entry: ActiveBackgroundedCall | SettledBackgroundedCall): string | undefined {
  return entry.name ?? (entry.state === 'running' ? undefined : entry.update.fallbackLabel)
}

function holdsSchedule(
  entry: ActiveBackgroundedCall | SettledBackgroundedCall,
  hold: AcpDialect['canOutliveFailedTurn']
): boolean {
  const name = entryName(entry)
  return Boolean(name && hold?.({ name }))
}

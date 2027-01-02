import { ClaudeTaskInvocations } from './claude-task-invocations'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import { isSettledBackgroundTaskState } from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  record,
  taskAliasId,
  CLAUDE_BACKGROUND_TASK_ROW_SUBTYPES
} from './claude-background-task-frames'
import {
  attributeClaudeBackgroundTaskRow,
  claudeBackgroundTaskPatchChange,
  claudeBackgroundTaskToolUseId,
  canonicalClaudeBackgroundTaskId,
  claudeMonitorRowOwnedBySelection,
  finalizeClaudeBackgroundTaskRow,
  newClaudeBackgroundTaskRow,
  newClaudeBackgroundTaskRowFromNotification,
  reviseClaudeBackgroundTaskRow,
  type ClaudeBackgroundTaskChange,
  type ClaudeBackgroundTaskRow
} from './claude-background-task-row-lifecycle'
import {
  ClaudeBackgroundTaskLedgers,
  ensureClaudeBackgroundTaskRowSlot,
  type ClaudeBackgroundTaskLedgerSizes
} from './claude-background-task-memory'
import {
  ClaudeBackgroundTaskRowWriter,
  createClaudeBackgroundTaskTurnOpener,
  wakeClaudeTaskNotification
} from './claude-background-task-row-writer'
import { observeClaudeBackgroundTaskStart } from './claude-background-task-start'
import { observeOwnedClaudeBackgroundTaskRoster } from './claude-background-task-roster'
import { ClaudeSubagentIds } from '../subagents/claude-subagent-id-aliases'
import { ClaudeOverflowTerminalRows } from './claude-overflow-terminal-rows'

const MAX_TASK_ROWS = 64

/** Losing contact allows a late ending. An unreadable notification is already final. */
const awaitsClaudeTaskEnding = (row: ClaudeBackgroundTaskRow): boolean =>
  !row.terminalNotificationReceived &&
  (row.block.state === 'unverifiable' || !isSettledBackgroundTaskState(row.block.state))

export type ClaudeBackgroundTaskRowsDeps = {
  sink: StructuredAgentSessionEventSink
  /** Require a forwarded top-level invocation on first admission to exclude nested children. */
  isForwardedParentTool: (toolUseId: string) => boolean
  /** Recover earlier-run subagent ownership when Claude does not repeat its announcement. */
  taskInvocations?: ClaudeTaskInvocations
  rosteredByEarlierRun?: (taskId: string) => boolean
  /** Reopen provider-resumed turns before journaling output so the session reports working. */
  openOutputTurn?: (frame: Record<string, unknown>, observedAt: number, origin?: string) => void
  resolveTaskNotificationOrigin?: (taskId: string, toolUseId?: string) => string | undefined
  /** The turn a row written now belongs to: the open one, else the conversation. */
  turnScope: () => AgentJournalTurnScope
  onPersistenceFailure?: (error: Error) => void
  /** The agent was handed to the terminal host at quit, where its open tasks keep running. */
  handedOff?: () => boolean
  now?: () => number
}

export class ClaudeBackgroundTaskRows {
  private readonly rows = new Map<string, ClaudeBackgroundTaskRow>()
  private readonly writer: ClaudeBackgroundTaskRowWriter
  private readonly openTurn: ReturnType<typeof createClaudeBackgroundTaskTurnOpener>
  private readonly overflowTerminalRows: ClaudeOverflowTerminalRows
  private readonly ledgers = new ClaudeBackgroundTaskLedgers()
  private readonly ids = new ClaudeSubagentIds()
  private readonly now: () => number
  private readonly taskInvocations: ClaudeTaskInvocations

  constructor(private readonly deps: ClaudeBackgroundTaskRowsDeps) {
    this.taskInvocations = deps.taskInvocations ?? new ClaudeTaskInvocations()
    this.now = deps.now ?? (() => Date.now())
    this.openTurn = createClaudeBackgroundTaskTurnOpener(
      deps.openOutputTurn,
      this.taskInvocations,
      deps.resolveTaskNotificationOrigin
    )
    this.writer = new ClaudeBackgroundTaskRowWriter(
      deps.sink,
      deps.turnScope,
      deps.onPersistenceFailure
    )
    this.overflowTerminalRows = new ClaudeOverflowTerminalRows(
      this.ledgers,
      this.now,
      (id, row, openOutputTurn) => this.writeRow(id, row, openOutputTurn)
    )
  }

  /** @internal Ledger sizes exposed for eviction tests. */
  get ledgerSizes(): ClaudeBackgroundTaskLedgerSizes & { readonly overflowTerminalRows: number } {
    return { ...this.ledgers.sizes, overflowTerminalRows: this.overflowTerminalRows.size }
  }

  /** Notification frames that already opened a wake turn; a redelivered one must not open another. */
  private readonly wakeFrames = new BoundedMap<string, true>({ maxEntries: 64 })

  /** Null outside observe so teardown writes cannot reopen a turn. */
  private journaling: { frame: Record<string, unknown>; observedAt: number } | null = null

  observe(message: Record<string, unknown>, observedAt: number = this.now()): boolean {
    this.taskInvocations.observe(message)
    this.journaling = { frame: message, observedAt }
    // Claude wakes the lead for any task the lead launched, rowless subagents included; open that turn at the notification, once per frame.
    wakeClaudeTaskNotification({
      message,
      ids: this.ids,
      invocations: this.taskInvocations,
      wakeFrames: this.wakeFrames,
      isForwardedParentTool: this.deps.isForwardedParentTool,
      open: (id, origin) => this.openTurn(this.journaling, true, id, undefined, origin)(),
      resolveOrigin: this.deps.resolveTaskNotificationOrigin
    })
    try {
      return this.observeFrame(message)
    } finally {
      this.journaling = null
    }
  }

  /** Monitor results may precede announcements; their notifications belong to the tool call. */
  observeMonitorToolResult(taskId: unknown, toolUseId?: string): void {
    const id = taskAliasId(taskId)
    if (id !== undefined) {
      this.taskInvocations.excludeMonitor(id, toolUseId)
    }
  }

  private observeFrame(message: Record<string, unknown>): boolean {
    if (message.type !== 'system') {
      return false
    }
    if (message.subtype === 'background_tasks_changed') {
      if (!Array.isArray(message.tasks)) {
        return false
      }
      observeOwnedClaudeBackgroundTaskRoster({
        tasks: message.tasks,
        rows: this.rows,
        invocations: this.taskInvocations,
        revise: (id, change) => this.revise(id, change),
        attribute: attributeClaudeBackgroundTaskRow,
        admit: (id, task) => this.observeStart(id, task, true)
      })
      this.loseContact(this.taskInvocations.unlistedBy(message))
      return true
    }
    if (
      typeof message.subtype !== 'string' ||
      !CLAUDE_BACKGROUND_TASK_ROW_SUBTYPES.has(message.subtype)
    ) {
      return false
    }
    const id = canonicalClaudeBackgroundTaskId(message, this.ids)
    if (id === null) {
      return false
    }
    const selected = this.taskInvocations.selection(message, id)
    // A tool alias can identify a task even when the frame omitted task_id.
    if (
      !selected &&
      this.taskInvocations.isStaleCommandUpdate(
        id,
        claudeBackgroundTaskToolUseId(message),
        taskAliasId(message.run_id)
      )
    ) {
      return true
    }
    // A Monitor never opens a row, but one an earlier app opened still settles.
    const dropMonitor =
      selected?.invocation.monitor && !claudeMonitorRowOwnedBySelection(this.rows.get(id), selected)
    if (selected?.replayed || selected?.invocation.excluded || dropMonitor) {
      return true
    }
    if (selected?.current === false) {
      if (message.subtype !== 'task_notification' || this.taskInvocations.rostered(id, selected)) {
        return true
      }
      const generation = this.ledgers.generations.next(id)
      const row = newClaudeBackgroundTaskRowFromNotification(id, message, this.now(), generation)
      row.invocation = selected.invocation
      this.writeRow(id, row)
      return true
    }
    if (message.subtype === 'task_started') {
      // Redelivering a foreground start cannot move a backgrounded command back.
      if (
        message.is_backgrounded === false &&
        selected?.invocation.command &&
        this.rows.get(id)?.invocation === selected.invocation
      ) {
        return true
      }
      return this.observeStart(id, message)
    }
    if (
      message.subtype === 'task_updated' &&
      record(message.patch)?.is_backgrounded === true &&
      selected?.invocation.parentTaskId === undefined
    ) {
      this.observeStart(id, message, true)
    }
    if (this.ledgers.foreign.has(id)) {
      return true
    }
    if (!this.rows.has(id) && this.deps.rosteredByEarlierRun?.(id) === true) {
      this.ledgers.rememberForeign(id, 'roster')
      return true
    }
    return message.subtype === 'task_notification'
      ? this.observeNotification(id, message)
      : this.observePatch(id, message)
  }

  private observeStart(id: string, message: Record<string, unknown>, background = false): boolean {
    const selected = this.taskInvocations.selection(message, id)
    if (!selected?.acceptsStart || selected.invocation.excluded || selected.invocation.monitor) {
      return true
    }
    const { invocation } = selected
    const owned = invocation.parentTaskId !== undefined
    let start = message
    if (background && !owned) {
      // A timeout can move a known command into the background. The task ID alone can be reused.
      const { command, toolUseId } = invocation
      const runId = taskAliasId(message.run_id)
      if (
        !command ||
        !toolUseId ||
        this.ledgers.foreign.get(id) !== 'foreground' ||
        message.owned_by_subagent === true ||
        !this.deps.isForwardedParentTool(toolUseId) ||
        (claudeBackgroundTaskToolUseId(message) !== toolUseId &&
          (!runId || runId !== command.runId))
      ) {
        return true
      }
      // A roster proves membership only. A patch or notification supplies the outcome.
      start = { task_type: command.taskType, description: message.description }
    } else if (background && this.ledgers.terminalTaskIds.has(id)) {
      return true
    }
    return observeClaudeBackgroundTaskStart({
      id,
      message: {
        ...start,
        ...(background ? { is_backgrounded: true } : {}),
        tool_use_id: invocation.toolUseId
      },
      owned,
      rows: this.rows,
      ledgers: this.ledgers,
      isForwardedParentTool: this.deps.isForwardedParentTool,
      openRow: (taskId, frame) => this.openRow(taskId, frame, !background),
      refresh: (id) => this.write(id),
      maxRows: MAX_TASK_ROWS
    })
  }

  /** Saved rows of a kept agent. `openIds` is every task still open or just ended, when known. */
  adoptKept(saved: readonly ClaudeBackgroundTaskRow[], openIds?: ReadonlySet<string>): void {
    for (const row of saved) {
      if (!this.rows.has(row.block.taskId)) {
        this.rows.set(row.block.taskId, row)
      }
    }
    if (openIds) {
      this.loseContact([...this.rows.keys()].filter((id) => !openIds.has(id)))
    }
  }

  /** Commands that ended without saying how; a late terminal frame still supplies the outcome. */
  private loseContact(ids: readonly string[]): void {
    for (const id of ids) {
      const block = this.rows.get(id)?.block
      if (block?.kind === 'command' && !isSettledBackgroundTaskState(block.state)) {
        this.revise(id, { state: 'unverifiable' })
      }
    }
  }

  settleSession(): void {
    for (const [id, row] of this.deps.handedOff?.() ? [] : this.rows) {
      if (!isSettledBackgroundTaskState(row.block.state)) {
        this.revise(id, { state: 'unverifiable' }, true)
      }
    }
    this.writer.settlePendingWrites()
  }

  dispose(): void {
    this.settleSession()
    this.rows.clear()
    this.writer.dispose()
    this.overflowTerminalRows.clear()
    this.ledgers.clear()
    this.ids.clear()
  }

  retryPendingWrites = () => this.writer.retryPendingWrites()

  private openRow(id: string, message: Record<string, unknown>, openTurn: boolean): void {
    const generation = this.ledgers.generations.next(id)
    const row = newClaudeBackgroundTaskRow(id, message, this.now(), generation)
    row.invocation = this.taskInvocations.get(id, claudeBackgroundTaskToolUseId(message))
    this.rows.set(id, row)
    this.write(id, openTurn)
  }

  private observeNotification(id: string, message: Record<string, unknown>): boolean {
    if (this.ledgers.fallbackTaskIds.has(id)) {
      this.ledgers.rememberTerminal(this.rows, id, claudeBackgroundTaskToolUseId(message))
      this.overflowTerminalRows.observeNotification(id, message)
      return true
    }
    const row = this.rows.get(id)
    if (row && row.terminalNotificationReceived) {
      return true
    }
    // Remember terminal evidence even without admission so late announcements cannot resurrect work.
    this.ledgers.rememberTerminal(this.rows, id, claudeBackgroundTaskToolUseId(message))
    if (!row) {
      return this.openTerminalRow(id, message)
    }
    const wasLive = awaitsClaudeTaskEnding(row)
    finalizeClaudeBackgroundTaskRow(row, message, this.now())
    if (row.block.usageLimitedAgents) {
      // wakeClaudeTaskNotification has already opened the reply when Claude was idle.
      const scope = this.deps.turnScope()
      if (scope.kind === 'turn') {
        row.block.usageLimitTurnItemId = scope.turnItemId
      }
    }
    this.write(id, wasLive)
    return true
  }

  // A terminal frame supplies its own outcome; a retained row only enriches it.
  private openTerminalRow(id: string, message: Record<string, unknown>): boolean {
    if (!ensureClaudeBackgroundTaskRowSlot(this.rows, MAX_TASK_ROWS)) {
      this.overflowTerminalRows.observeNotificationWithoutSlot(id, message)
      return true
    }
    const generation = this.ledgers.generations.next(id)
    const row = newClaudeBackgroundTaskRowFromNotification(id, message, this.now(), generation)
    row.invocation = this.taskInvocations.get(id, claudeBackgroundTaskToolUseId(message))
    this.rows.set(id, row)
    this.write(id)
    return true
  }

  private observePatch(id: string, message: Record<string, unknown>): boolean {
    if (this.ledgers.fallbackTaskIds.has(id)) {
      const change = claudeBackgroundTaskPatchChange(message)
      if (change.state && isSettledBackgroundTaskState(change.state)) {
        this.taskInvocations.settleFrame(id, message)
        this.ledgers.rememberTerminal(this.rows, id, claudeBackgroundTaskToolUseId(message))
        this.overflowTerminalRows.observePatch(id, message, change)
        return true
      }
      return false
    }
    const row = this.rows.get(id)
    if (row && !awaitsClaudeTaskEnding(row)) {
      return true
    }
    const patch = record(message.patch)
    // Retain ownership of admitted rows even if later patches mark the task foreground.
    if (patch?.is_backgrounded === false && !this.rows.has(id)) {
      this.ledgers.rememberForeign(id, 'foreground')
      return true
    }
    const change = claudeBackgroundTaskPatchChange(message)
    if (change.state && isSettledBackgroundTaskState(change.state)) {
      this.taskInvocations.settleFrame(id, message)
      this.ledgers.rememberTerminal(this.rows, id, claudeBackgroundTaskToolUseId(message))
    }
    if (row) {
      this.revise(id, change)
    }
    return true
  }

  private revise(id: string, change: ClaudeBackgroundTaskChange, lifecycle = false): void {
    const row = this.rows.get(id)
    if (!row) {
      return
    }
    const wasLive = awaitsClaudeTaskEnding(row)
    reviseClaudeBackgroundTaskRow(row, change, this.now())
    this.write(id, wasLive, lifecycle)
  }

  private write(id: string, openOutputTurn = true, lifecycle = false): void {
    const row = this.rows.get(id)
    if (row) {
      this.writeRow(id, row, openOutputTurn, lifecycle)
    }
  }

  private writeRow(
    id: string,
    row: ClaudeBackgroundTaskRow,
    openOutputTurn = true,
    lifecycle = false
  ): void {
    attributeClaudeBackgroundTaskRow(id, row)
    this.writer.write(id, row, this.openTurn(this.journaling, openOutputTurn, id, row), lifecycle)
  }
}

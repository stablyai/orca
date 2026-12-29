import type { ClaudeTaskInvocation } from './claude-task-invocations'
import type { AgentJournalProducerLinkage } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  canReplaceBackgroundTaskState,
  isSettledBackgroundTaskState
} from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import { usageLimitedWorkflowAgents } from '../child-work/claude-workflow-progress'
import type { ClaudeSubagentIds } from '../subagents/claude-subagent-id-aliases'
import { classifyClaudeBackgroundTaskKind } from '../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-background-task-kind'
import {
  liveClaudeTaskRunState,
  record,
  taskAliasId,
  taskDescription,
  taskId,
  taskName,
  taskText,
  taskUsageTotalTokens,
  terminalClaudeTaskRunState
} from './claude-background-task-frames'

export type ClaudeBackgroundTaskRow = {
  block: NativeChatBackgroundTaskBlock
  linkage?: AgentJournalProducerLinkage
  invocation?: ClaudeTaskInvocation
  lastSerialized: string | null
  /** Immutable alias for persistence/coalescing; the final frame may enrich the block's parent. */
  toolUseId?: string
  terminalNotificationReceived: boolean
  generation: number
}

export type ClaudeBackgroundTaskChange = {
  state?: NativeChatBackgroundTaskBlock['state'] | null
  label?: string | undefined
  kind?: NativeChatBackgroundTaskBlock['kind'] | undefined
  summary?: string | undefined
  error?: string | undefined
  outputFile?: string | undefined
  tokens?: number | undefined
  usageLimitedAgents?: number | undefined
}

export function canonicalClaudeBackgroundTaskId(
  message: Record<string, unknown>,
  ids: ClaudeSubagentIds
): string | null {
  const declared = taskId(message)
  const toolUseId = claudeBackgroundTaskToolUseId(message)
  if (declared === null) {
    const aliased = toolUseId === undefined ? null : ids.canonical(toolUseId)
    return aliased !== null && aliased !== toolUseId ? aliased : null
  }
  if (toolUseId !== undefined) {
    ids.alias(toolUseId, declared)
  }
  return declared
}

export function claudeBackgroundTaskToolUseId(
  message: Record<string, unknown>
): string | undefined {
  const patch = record(message.patch)
  return taskAliasId(message.tool_use_id) ?? taskAliasId(patch?.tool_use_id)
}

export function claudeBackgroundTaskNotificationChange(
  message: Record<string, unknown>
): ClaudeBackgroundTaskChange {
  return {
    summary: taskText(message.summary),
    error: taskText(message.error),
    outputFile: taskText(message.output_file),
    tokens: taskUsageTotalTokens(message)
  }
}

export function claudeBackgroundTaskPatchChange(
  message: Record<string, unknown>
): ClaudeBackgroundTaskChange {
  const patch = record(message.patch) ?? message
  const status = patch.status ?? message.status
  const terminal = terminalClaudeTaskRunState(status)
  return {
    state: terminal ?? liveClaudeTaskRunState(status),
    label:
      message.subtype === 'task_progress'
        ? undefined
        : (taskDescription(patch.description) ?? taskName(patch)),
    kind: 'task_type' in patch ? classifyClaudeBackgroundTaskKind(patch.task_type) : undefined,
    error: taskText(patch.error),
    tokens: taskUsageTotalTokens(message),
    usageLimitedAgents: usageLimitedWorkflowAgents(message.workflow_progress)
  }
}

export function newClaudeBackgroundTaskRow(
  id: string,
  message: Record<string, unknown>,
  now: number,
  generation: number
): ClaudeBackgroundTaskRow {
  const totalTokens = taskUsageTotalTokens(message)
  const toolUseId = claudeBackgroundTaskToolUseId(message)
  return {
    lastSerialized: null,
    terminalNotificationReceived: false,
    generation,
    ...(toolUseId === undefined ? {} : { toolUseId }),
    block: {
      type: 'background-task',
      taskId: id,
      kind: classifyClaudeBackgroundTaskKind(message.task_type),
      label: taskDescription(message.description) ?? taskName(message) ?? '',
      ...(toolUseId === undefined ? {} : { parentToolUseId: toolUseId }),
      state:
        terminalClaudeTaskRunState(message.status) ??
        liveClaudeTaskRunState(message.status) ??
        'working',
      startedAt: now,
      ...(totalTokens === undefined ? {} : { tokens: totalTokens })
    }
  }
}

/** A terminal notification can supply an outcome without a prior announcement. */
export function newClaudeBackgroundTaskRowFromNotification(
  id: string,
  message: Record<string, unknown>,
  now: number,
  generation: number
): ClaudeBackgroundTaskRow {
  const row = newClaudeBackgroundTaskRow(id, message, now, generation)
  finalizeClaudeBackgroundTaskRow(row, message, now)
  return row
}

/** A status patch is provisional; the notification supplies the final verdict. */
export function finalizeClaudeBackgroundTaskRow(
  row: ClaudeBackgroundTaskRow,
  message: Record<string, unknown>,
  now: number
): void {
  reviseClaudeBackgroundTaskRow(row, claudeBackgroundTaskNotificationChange(message), now)
  const notificationToolUseId = claudeBackgroundTaskToolUseId(message)
  row.block = {
    ...row.block,
    ...(row.block.parentToolUseId === undefined && notificationToolUseId !== undefined
      ? { parentToolUseId: notificationToolUseId }
      : {}),
    // A notification ends tracking even when its verdict is unreadable.
    state: terminalClaudeTaskRunState(message.status) ?? 'unverifiable',
    settledAt: now
  }
  row.terminalNotificationReceived = true
}

export function shouldRestartClaudeBackgroundTaskRow(
  row: ClaudeBackgroundTaskRow,
  message: Record<string, unknown>
): boolean {
  if (!isSettledBackgroundTaskState(row.block.state) || row.block.startedAt === undefined) {
    return false
  }
  const toolUseId = claudeBackgroundTaskToolUseId(message)
  // Only distinct, known parent aliases prove a restart; a parentless run remains ambiguous.
  const parentToolUseId = row.block.parentToolUseId
  return parentToolUseId !== undefined && toolUseId !== undefined && toolUseId !== parentToolUseId
}

// Subagents use their own roster; monitors are ambient and unknown kinds lack a transcript contract.
const MATERIALIZED_TASK_KINDS: ReadonlySet<NativeChatBackgroundTaskBlock['kind']> = new Set([
  'command',
  'workflow'
])

export function isClaudeBackgroundTranscriptTask(
  message: Record<string, unknown>,
  kind: NativeChatBackgroundTaskBlock['kind']
): boolean {
  // Foreground work already has its invoking tool row.
  return MATERIALIZED_TASK_KINDS.has(kind) && message.is_backgrounded !== false
}

export function reviseClaudeBackgroundTaskRow(
  row: ClaudeBackgroundTaskRow,
  change: ClaudeBackgroundTaskChange,
  now: number
): void {
  const next: NativeChatBackgroundTaskBlock = { ...row.block }
  if (change.label && !next.label) {
    next.label = change.label
  }
  if (change.kind !== undefined && change.kind !== 'unknown') {
    next.kind = change.kind
  }
  if (change.summary !== undefined) {
    next.summary = change.summary
  }
  if (change.error !== undefined) {
    next.error = change.error
  }
  if (change.outputFile !== undefined) {
    next.outputFile = change.outputFile
  }
  if (change.tokens !== undefined) {
    next.tokens = change.tokens
  }
  if (change.usageLimitedAgents !== undefined) {
    // Zero clears it: a retried agent can still finish.
    next.usageLimitedAgents = change.usageLimitedAgents || undefined
  }
  if (change.state && canReplaceBackgroundTaskState(next.state, change.state)) {
    next.state = change.state
    if (isSettledBackgroundTaskState(change.state)) {
      next.settledAt = now
    }
  }
  row.block = next
}

export function attributeClaudeBackgroundTaskRow(id: string, row: ClaudeBackgroundTaskRow): void {
  const invocation = row.invocation
  const toolUseId = invocation?.toolUseId
  if (toolUseId && row.block.parentToolUseId === undefined) {
    row.block = { ...row.block, parentToolUseId: toolUseId }
  }
  const parent = invocation?.reportedParentTaskId
  if (parent) {
    row.linkage = {
      agentId: id,
      parentAgentId: parent,
      producerKind: 'background',
      ...(toolUseId ? { providerParentRef: toolUseId } : {})
    }
  }
}

export function claudeMonitorRowOwnedBySelection(
  row: ClaudeBackgroundTaskRow | undefined,
  selected: { invocation: ClaudeTaskInvocation; current: boolean } | undefined
): boolean {
  if (!selected?.current || !row) {
    return false
  }
  return row.invocation !== undefined
    ? row.invocation === selected.invocation
    : row.toolUseId === undefined ||
        selected.invocation.toolUseId === undefined ||
        row.toolUseId === selected.invocation.toolUseId
}

// Track Antigravity backgrounded commands and schedule timers/crons that outlive completed tool calls.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { SessionUpdate, ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpIdleWorkChange } from './acp-dialect'

// Grace past a one-shot timer's scheduled duration for jitter and wakeup delivery.
const ONE_SHOT_TIMER_GRACE_MS = 60_000

const BACKGROUND_TASK_LINE =
  /^Tool is running as a background task with task id:\s*([^\s"'`,;)\]]+)/im
const EXPLICIT_TASK_ID = /\btask(?:[\s_]+id)?:\s*"?([^\s"'`,;)\]]+)"?/i
const SYSTEM_MESSAGE_OPEN = '<SYSTEM_MESSAGE>'
const SYSTEM_MESSAGE_CLOSE = '</SYSTEM_MESSAGE>'
const WAKEUP_HEADER_FINISHED_TASK =
  /^(?:\[Message\][^\n]*\bcontent=\s*)?Task id "([^"]+)" (?:finished|failed|cancelled|canceled|killed|stopped|exited)\b/i
const TERMINAL_TASK_STATUS =
  /^\s*Status:\s*(?:DONE|COMPLETED|FAILED|ERROR|KILLED|CANCELLED|CANCELED|STOPPED|EXITED)\b/im
const RUNNING_TASK_STATUS = /^\s*Status:\s*RUNNING\b/im
const TASK_NOT_RUNNING = /\b(?:task is not running|task not found|no such task)\b/i
const NO_RUNNING_TASKS = /\bno (?:running|active) tasks\b|^\s*(?:none|\[\s*\])\s*$/i

const optionalId = lazyZodSchema(() => z.string().trim().min(1).optional())

const scheduleInputSchema = lazyZodSchema(() =>
  z.looseObject({
    DurationSeconds: z.number().finite().nonnegative().optional(),
    durationSeconds: z.number().finite().nonnegative().optional(),
    duration_seconds: z.number().finite().nonnegative().optional(),
    CronExpression: optionalId,
    cronExpression: optionalId,
    cron_expression: optionalId
  })
)

const manageTaskInputSchema = lazyZodSchema(() =>
  z.looseObject({
    Action: optionalId,
    action: optionalId,
    TaskId: optionalId,
    taskId: optionalId,
    task_id: optionalId
  })
)

const rawTaskOutputSchema = lazyZodSchema(() =>
  z.looseObject({
    taskId: optionalId,
    TaskId: optionalId,
    task_id: optionalId,
    background: z.boolean().optional(),
    exitCode: z.number().int().safe().optional(),
    exit_code: z.number().int().safe().optional()
  })
)

const rawOutputTextSchema = lazyZodSchema(() =>
  z.looseObject({
    combinedOutput: z.string().optional(),
    combined_output: z.string().optional(),
    stdout: z.string().optional(),
    stderr: z.string().optional(),
    output: z.string().optional(),
    text: z.string().optional()
  })
)

function readRawOutputText(rawOutput: unknown): string | undefined {
  if (typeof rawOutput === 'string') {
    return rawOutput.length > 0 ? rawOutput : undefined
  }
  const parsed = rawOutputTextSchema.safeParse(rawOutput).data
  if (!parsed) {
    return undefined
  }
  const combined = parsed.combinedOutput ?? parsed.combined_output
  if (combined) {
    return combined
  }
  const stream = [parsed.stdout, parsed.stderr].filter((part): part is string => Boolean(part))
  if (stream.length > 0) {
    return stream.join('\n')
  }
  return parsed.output || parsed.text || undefined
}

function readUpdateText(update: ToolCallUpdate, fallback?: string): string {
  const parts = update.content?.flatMap((block) =>
    block.type === 'content' && block.content.type === 'text' ? [block.content.text] : []
  )
  const contentText = parts?.length ? parts.join('\n') : undefined
  if (contentText) {
    return contentText
  }
  return readRawOutputText(update.rawOutput) ?? fallback ?? ''
}

function rawOutputExitCode(rawOutput: unknown): number | undefined {
  const parsed = rawTaskOutputSchema.safeParse(rawOutput).data
  return parsed?.exitCode ?? parsed?.exit_code
}

function structuredTaskId(rawOutput: unknown): string | undefined {
  const parsed = rawTaskOutputSchema.safeParse(rawOutput).data
  return parsed?.taskId ?? parsed?.TaskId ?? parsed?.task_id
}

function extractBackgroundTaskId(text: string, rawOutput: unknown): string | undefined {
  const match = BACKGROUND_TASK_LINE.exec(text)
  if (match?.[1]) {
    return match[1]
  }
  const parsed = rawTaskOutputSchema.safeParse(rawOutput).data
  return parsed?.background === true
    ? (parsed.taskId ?? parsed.TaskId ?? parsed.task_id)
    : undefined
}

function extractScheduleTaskId(text: string, rawOutput: unknown, toolCallId: string): string {
  const fromBackground = extractBackgroundTaskId(text, rawOutput)
  if (fromBackground) {
    return fromBackground
  }
  const fromStructured = structuredTaskId(rawOutput)
  if (fromStructured) {
    return fromStructured
  }
  const fromText = EXPLICIT_TASK_ID.exec(text)?.[1]
  return fromText || `schedule:${toolCallId}`
}

function normalizedName(update: ToolCallUpdate, tool?: AgentJournalToolCallItem): string {
  return (tool?.name ?? update.name ?? update.title ?? '').trim().toLowerCase()
}

function isManageTaskName(name: string): boolean {
  return (
    name === 'manage_task' ||
    name === 'run manage_task' ||
    name.startsWith('manage_task') ||
    name.startsWith('manage task') ||
    name.startsWith('list task') ||
    name.startsWith('kill task') ||
    name.startsWith('task status')
  )
}

function isScheduleName(name: string): boolean {
  return (
    name === 'schedule' ||
    name === 'run schedule' ||
    name.startsWith('schedule:') ||
    name.startsWith('schedule ')
  )
}

function isBackgroundLaunchTool(name: string, update: ToolCallUpdate): boolean {
  return (
    update.kind === 'execute' ||
    name === 'execute' ||
    name === 'run_command' ||
    name === 'run_workflow'
  )
}

function handleManageTask(
  tool: AgentJournalToolCallItem,
  text: string
): AcpIdleWorkChange | undefined {
  const parsed = manageTaskInputSchema.safeParse(tool.input).data
  const action = (parsed?.Action ?? parsed?.action)?.toLowerCase()
  const taskId = parsed?.TaskId ?? parsed?.taskId ?? parsed?.task_id
  const succeeded =
    tool.state === 'completed' && (tool.exitCode === undefined || tool.exitCode === 0)

  if (action === 'kill' && taskId) {
    if (succeeded || TASK_NOT_RUNNING.test(text)) {
      return { settled: [taskId] }
    }
    return undefined
  }
  if (action === 'status' && taskId && (succeeded || TASK_NOT_RUNNING.test(text))) {
    if (TERMINAL_TASK_STATUS.test(text) || TASK_NOT_RUNNING.test(text)) {
      return { settled: [taskId] }
    }
    if (succeeded && RUNNING_TASK_STATUS.test(text)) {
      return { open: [taskId] }
    }
    return undefined
  }
  if (action === 'list' && succeeded) {
    if (NO_RUNNING_TASKS.test(text)) {
      return { runningSnapshot: [] }
    }
    return undefined
  }
  return undefined
}

function handleSchedule(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem,
  text: string,
  at: number
): AcpIdleWorkChange | undefined {
  if (tool.state !== 'completed' || (tool.exitCode !== undefined && tool.exitCode !== 0)) {
    return undefined
  }
  const parsed = scheduleInputSchema.safeParse(tool.input).data
  const cron = parsed?.CronExpression ?? parsed?.cronExpression ?? parsed?.cron_expression
  const durationSeconds =
    parsed?.DurationSeconds ?? parsed?.durationSeconds ?? parsed?.duration_seconds
  const id = extractScheduleTaskId(text, update.rawOutput, update.toolCallId)
  if (cron) {
    return { open: [id] }
  }
  if (durationSeconds !== undefined) {
    return {
      open: [id],
      deadlines: { [id]: at + Math.ceil(durationSeconds * 1000) + ONE_SHOT_TIMER_GRACE_MS }
    }
  }
  const fallbackBg = extractBackgroundTaskId(text, update.rawOutput)
  return fallbackBg ? { open: [fallbackBg] } : undefined
}

/** Interpret Antigravity tool completions that open or settle out-of-turn background work. */
export function antigravityToolIdleWork(
  update: ToolCallUpdate,
  tool?: AgentJournalToolCallItem,
  at = Date.now()
): AcpIdleWorkChange | undefined {
  if (tool?.mcpIdentity !== undefined) {
    return undefined
  }
  const text = readUpdateText(update, tool?.output?.head)
  // An execute call handed off mid-turn may settle its tool call with a background task id.
  if (!tool) {
    const exitCode = rawOutputExitCode(update.rawOutput)
    if (update.status !== 'completed' || (exitCode !== undefined && exitCode !== 0)) {
      return undefined
    }
    const bgId = extractBackgroundTaskId(text, update.rawOutput)
    return bgId ? { open: [bgId] } : undefined
  }
  if (tool.state === 'running') {
    return undefined
  }
  const name = normalizedName(update, tool)
  if (isManageTaskName(name)) {
    return handleManageTask(tool, text)
  }
  if (isScheduleName(name)) {
    return handleSchedule(update, tool, text, at)
  }
  if (
    isBackgroundLaunchTool(name, update) &&
    tool.state === 'completed' &&
    (tool.exitCode === undefined || tool.exitCode === 0)
  ) {
    const bgId = extractBackgroundTaskId(text, update.rawOutput)
    return bgId ? { open: [bgId] } : undefined
  }
  return undefined
}

function unwrapSystemMessages(text: string): string[] | undefined {
  let rest = text.trim()
  if (!rest.startsWith(SYSTEM_MESSAGE_OPEN)) {
    return undefined
  }
  const bodies: string[] = []
  while (rest.length > 0) {
    if (!rest.startsWith(SYSTEM_MESSAGE_OPEN)) {
      return undefined
    }
    const afterOpen = rest.slice(SYSTEM_MESSAGE_OPEN.length)
    const closeIdx = afterOpen.indexOf(SYSTEM_MESSAGE_CLOSE)
    if (closeIdx === -1) {
      return undefined
    }
    const inner = afterOpen.slice(0, closeIdx)
    if (inner.includes(SYSTEM_MESSAGE_OPEN)) {
      return undefined
    }
    const trimmed = inner.trim()
    if (trimmed) {
      bodies.push(trimmed)
    }
    rest = afterOpen.slice(closeIdx + SYSTEM_MESSAGE_CLOSE.length).trim()
  }
  return bodies.length > 0 ? bodies : undefined
}

/** Settle tracked background tasks when Antigravity delivers a completion system wakeup. */
export function antigravityNotificationIdleWork(
  update: SessionUpdate
): AcpIdleWorkChange | undefined {
  if (update.sessionUpdate !== 'user_message_chunk' || update.content.type !== 'text') {
    return undefined
  }
  const bodies = unwrapSystemMessages(update.content.text)
  if (!bodies) {
    return undefined
  }
  const settled: string[] = []
  for (const body of bodies) {
    // Only inspect each envelope's header line so command stdout cannot spoof task completion.
    const firstLine = body.split(/\r?\n/, 1)[0] ?? ''
    const id = WAKEUP_HEADER_FINISHED_TASK.exec(firstLine)?.[1]?.trim()
    if (id) {
      settled.push(id)
    }
  }
  return settled.length > 0 ? { settled } : undefined
}

export const ANTIGRAVITY_IDLE_WORK_HOOKS = {
  toolIdleWork: antigravityToolIdleWork,
  notificationIdleWork: antigravityNotificationIdleWork
} as const

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { SessionUpdate, ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpBackgroundTaskUpdate, AcpDialect } from './acp-dialect'

// A running receipt has no end of its own; completion arrives later as text or opencode/shell meta.
const SHELL_NOTICE_OPEN = '<background-result'
const SHELL_NOTICE_TAIL_MAX = 8_192
const SHELL_INFO_META = 'opencode/shell'
const backgroundShellSchema = lazyZodSchema(() =>
  z.looseObject({
    metadata: z
      .looseObject({
        status: z.string().optional().catch(undefined),
        shellID: z.string().trim().min(1).optional().catch(undefined),
        exit: z.number().int().nullable().optional().catch(undefined),
        killed: z.boolean().optional().catch(undefined)
      })
      .optional()
  })
)
const shellCommandInputSchema = lazyZodSchema(() =>
  z.looseObject({ command: z.string().trim().min(1) })
)
const STOPPED_SHELL_STATUSES = new Set(['killed', 'cancelled'])
const FAILED_SHELL_STATUSES = new Set(['failed', 'timeout', 'error'])
const DONE_SHELL_STATUSES = new Set(['completed', 'exited'])

function parseShellMetadata(rawOutput: unknown) {
  if (typeof rawOutput !== 'object' || rawOutput === null || !('metadata' in rawOutput)) {
    return undefined
  }
  return backgroundShellSchema.safeParse(rawOutput).data?.metadata
}

function shellTerminalState(
  metadata: NonNullable<ReturnType<typeof parseShellMetadata>>
): 'idle' | 'blocked' | 'done' | undefined {
  const status = metadata.status?.toLowerCase()
  if (status === 'running') {
    return undefined
  }
  if (metadata.killed === true || (status !== undefined && STOPPED_SHELL_STATUSES.has(status))) {
    return 'idle'
  }
  if (
    (status !== undefined && FAILED_SHELL_STATUSES.has(status)) ||
    (typeof metadata.exit === 'number' && metadata.exit !== 0)
  ) {
    return 'blocked'
  }
  return (status !== undefined && DONE_SHELL_STATUSES.has(status)) || metadata.exit === 0
    ? 'done'
    : undefined
}

export function opencodeToolReceiptRunning(update: ToolCallUpdate): string | false {
  if (update.status !== 'completed') {
    return false
  }
  const metadata = parseShellMetadata(update.rawOutput)
  return metadata?.status?.toLowerCase() === 'running' && metadata.shellID
    ? metadata.shellID
    : false
}

export function opencodeToolBackgroundTasks(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem,
  at?: number
): AcpBackgroundTaskUpdate[] {
  if (update.status !== 'completed' && update.status !== 'failed') {
    return []
  }
  const metadata = parseShellMetadata(update.rawOutput)
  if (!metadata?.shellID) {
    return []
  }
  if (update.status === 'completed' && metadata.status?.toLowerCase() === 'running') {
    const command = shellCommandInputSchema.safeParse(tool.input).data?.command
    const label = command ?? (tool.name && tool.name !== 'tool' ? tool.name : undefined)
    return [
      {
        taskId: metadata.shellID,
        state: 'working',
        kind: 'command',
        parentToolUseId: update.toolCallId,
        wakePinned: true,
        ...(label ? { fallbackLabel: label } : {}),
        ...(at === undefined ? {} : { startedAt: at })
      }
    ]
  }
  const state = shellTerminalState(metadata)
  return state
    ? [
        {
          taskId: metadata.shellID,
          state,
          knownOnly: true,
          ...(at === undefined ? {} : { settledAt: at })
        }
      ]
    : []
}

type RunningShell = { taskId: string; label: string }

type ShellNotice = {
  kind?: string
  shellID?: string
  id?: string
  command?: string
  state?: string
  exit?: number
  killed?: boolean
  timeout?: boolean
}

const shellInfoSchema = lazyZodSchema(() =>
  z.looseObject({
    shellID: z.string().trim().min(1),
    state: z.string().optional().catch(undefined),
    exit: z.number().int().nullable().optional().catch(undefined),
    killed: z.boolean().optional().catch(undefined),
    timeout: z.boolean().optional().catch(undefined)
  })
)

type ShellNoticeTasks = {
  consumeShellNotice(
    text: string,
    at: number,
    read: typeof opencodeShellNoticesFromText
  ): AcpBackgroundTaskUpdate[]
  translate(updates: AcpBackgroundTaskUpdate[], join: ProviderTimelineJoin): ProviderTimelineEvent[]
}

function quotedAttributes(source: string): ShellNotice {
  const fields = new Map<string, string>()
  for (const match of source.matchAll(/([A-Za-z_][\w]*)\s*=\s*"([^"]*)"/g)) {
    const key = match[1]
    const value = match[2]
    if (key !== undefined && value !== undefined) {
      fields.set(key, value)
    }
  }
  const exit = fields.get('exit')
  return {
    ...(fields.has('kind') ? { kind: fields.get('kind') } : {}),
    ...(fields.has('shellID') ? { shellID: fields.get('shellID') } : {}),
    ...(fields.has('id') ? { id: fields.get('id') } : {}),
    ...(fields.has('command') ? { command: fields.get('command') } : {}),
    ...(fields.has('state') ? { state: fields.get('state') } : {}),
    ...(exit !== undefined && /^-?\d+$/.test(exit) ? { exit: Number(exit) } : {}),
    ...(fields.get('killed') === 'true' ? { killed: true } : {}),
    ...(fields.get('timeout') === 'true' ? { timeout: true } : {})
  }
}

function noticeTerminalState(notice: ShellNotice): 'idle' | 'blocked' | 'done' | undefined {
  const status = notice.state?.toLowerCase()
  const stopped =
    notice.killed === true || (status !== undefined && STOPPED_SHELL_STATUSES.has(status))
  return shellTerminalState({
    status: !stopped && notice.timeout === true ? 'timeout' : notice.state,
    ...(notice.exit === undefined ? {} : { exit: notice.exit }),
    ...(notice.killed === true ? { killed: true } : {})
  })
}

function noticeUpdate(
  taskId: string,
  notice: ShellNotice,
  at?: number
): AcpBackgroundTaskUpdate | undefined {
  const state = noticeTerminalState(notice)
  return state
    ? { taskId, state, knownOnly: true, ...(at === undefined ? {} : { settledAt: at }) }
    : undefined
}

function noticeTaskId(notice: ShellNotice, running: readonly RunningShell[]): string | undefined {
  if (notice.kind !== 'shell' || noticeTerminalState(notice) === undefined) {
    return undefined
  }
  if (notice.shellID) {
    return notice.shellID
  }
  if (notice.id && running.some((row) => row.taskId === notice.id)) {
    return notice.id
  }
  const command = notice.command?.trim()
  if (!command) {
    return undefined
  }
  const matches = running.filter((row) => row.label === command)
  return matches.length === 1 ? matches[0]?.taskId : undefined
}

function openerAt(source: string, from: number): number {
  let cursor = from
  while (cursor < source.length) {
    const start = source.indexOf(SHELL_NOTICE_OPEN, cursor)
    if (start === -1) {
      return -1
    }
    const next = source[start + SHELL_NOTICE_OPEN.length]
    if (next === undefined || next === '>' || /\s/u.test(next)) {
      return start
    }
    cursor = start + SHELL_NOTICE_OPEN.length
  }
  return -1
}

/** Complete `<background-result kind="shell">` openers. An unclosed opener stays in `pending`. */
export function opencodeShellNoticesFromText(
  text: string,
  pending: string,
  running: readonly RunningShell[],
  at?: number
): { updates: AcpBackgroundTaskUpdate[]; pending: string } {
  const source = pending + text
  const updates: AcpBackgroundTaskUpdate[] = []
  let cursor = 0
  while (cursor < source.length) {
    const start = openerAt(source, cursor)
    if (start === -1) {
      return { updates, pending: '' }
    }
    const end = source.indexOf('>', start)
    if (end === -1) {
      const tail = source.slice(start)
      return { updates, pending: tail.length > SHELL_NOTICE_TAIL_MAX ? '' : tail }
    }
    const notice = quotedAttributes(source.slice(start + SHELL_NOTICE_OPEN.length, end))
    const taskId = noticeTaskId(notice, running)
    const update = taskId ? noticeUpdate(taskId, notice, at) : undefined
    if (update) {
      updates.push(update)
    }
    cursor = end + 1
  }
  return { updates, pending: '' }
}

export function opencodeShellInfoTasks(
  update: SessionUpdate,
  at?: number
): AcpBackgroundTaskUpdate[] {
  if (update.sessionUpdate !== 'session_info_update') {
    return []
  }
  const parsed = shellInfoSchema.safeParse(update._meta?.[SHELL_INFO_META])
  if (!parsed.success) {
    return []
  }
  const { shellID, state, exit, killed, timeout } = parsed.data
  const settled = noticeUpdate(
    shellID,
    {
      kind: 'shell',
      ...(state === undefined ? {} : { state }),
      ...(typeof exit === 'number' ? { exit } : {}),
      ...(killed === true ? { killed } : {}),
      ...(timeout === true ? { timeout } : {})
    },
    at
  )
  return settled ? [settled] : []
}

export function opencodeShellNoticeEvents(
  context: {
    dialect: Pick<AcpDialect, 'readsBackgroundShellNotices'>
    backgroundTasks: ShellNoticeTasks
  },
  update: SessionUpdate,
  at: number,
  join: ProviderTimelineJoin
): ProviderTimelineEvent[] {
  if (!context.dialect.readsBackgroundShellNotices) {
    return []
  }
  if (update.sessionUpdate === 'session_info_update') {
    return context.backgroundTasks.translate(opencodeShellInfoTasks(update, at), join)
  }
  if (
    (update.sessionUpdate !== 'user_message_chunk' &&
      update.sessionUpdate !== 'agent_message_chunk') ||
    update.content.type !== 'text' ||
    !update.content.text
  ) {
    return []
  }
  return context.backgroundTasks.translate(
    context.backgroundTasks.consumeShellNotice(
      update.content.text,
      at,
      opencodeShellNoticesFromText
    ),
    join
  )
}

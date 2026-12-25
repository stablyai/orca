import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { isRecord } from '../../../shared/validation/record'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpBackgroundTaskUpdate, AcpDialectNotification } from './acp-dialect'

// OpenCode v2 reports background shells as completed calls with running metadata and no end notice.
const backgroundShellSchema = lazyZodSchema(() =>
  z.looseObject({
    metadata: z
      .looseObject({
        status: z.string().optional().catch(undefined),
        shellID: z.string().trim().min(1).optional().catch(undefined),
        pid: z.number().int().positive().optional().catch(undefined),
        exit: z.number().int().nullable().optional().catch(undefined),
        killed: z.boolean().optional().catch(undefined)
      })
      .optional()
  })
)
const shellCommandInputSchema = lazyZodSchema(() =>
  z.looseObject({ command: z.string().trim().min(1) })
)
const cancelInputSchema = lazyZodSchema(() => z.object({ ids: z.array(z.string()) }))
const STOPPED_SHELL_STATUSES = new Set(['killed', 'cancelled'])
const FAILED_SHELL_STATUSES = new Set(['failed', 'timeout'])
const DONE_SHELL_STATUSES = new Set(['completed', 'exited'])
// anomalyco/opencode#67647 reports settled background shells on session_info_update metadata.
const SHELL_NOTICE_META = 'opencode/shell'
const shellNoticeSchema = lazyZodSchema(() =>
  z.looseObject({
    shellID: z.string().trim().min(1),
    state: z.string().optional().catch(undefined),
    exit: z.number().int().nullable().optional().catch(undefined),
    killed: z.boolean().optional().catch(undefined)
  })
)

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

function settledShell(
  taskId: string,
  state: NonNullable<ReturnType<typeof shellTerminalState>>,
  at: number | undefined
): AcpBackgroundTaskUpdate {
  return { taskId, state, knownOnly: true, ...(at === undefined ? {} : { settledAt: at }) }
}

// OpenCode's quiet cancel suppresses the shell's wake; its result has one line per distinct input ID, in order.
function quietlyCancelledShells(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem,
  at: number | undefined
): AcpBackgroundTaskUpdate[] {
  const input = cancelInputSchema.safeParse(tool.input).data
  const [part] = update.content ?? []
  if (
    !input ||
    update.content?.length !== 1 ||
    part?.type !== 'content' ||
    part.content.type !== 'text'
  ) {
    return []
  }
  const lines = part.content.text.split('\n')
  const ids = [...new Set(input.ids)]
  if (lines.length !== ids.length) {
    return []
  }
  return ids.flatMap((taskId, i) =>
    lines[i] === `Cancelled ${taskId}.` ? [settledShell(taskId, 'idle', at)] : []
  )
}

export function opencodeToolReceiptRunning(
  update: ToolCallUpdate
): { taskId: string; pid?: number } | false {
  if (update.status !== 'completed') {
    return false
  }
  const metadata = parseShellMetadata(update.rawOutput)
  if (metadata?.status?.toLowerCase() !== 'running' || !metadata.shellID) {
    return false
  }
  return {
    taskId: metadata.shellID,
    ...(metadata.pid === undefined ? {} : { pid: metadata.pid })
  }
}

export function opencodeToolBackgroundTasks(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem,
  at?: number
): AcpBackgroundTaskUpdate[] {
  if (update.status !== 'completed' && update.status !== 'failed') {
    return []
  }
  if (tool.name === 'cancel' && update.status === 'completed') {
    return quietlyCancelledShells(update, tool, at)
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
        ...(metadata.pid === undefined ? {} : { pid: metadata.pid }),
        ...(label ? { fallbackLabel: label } : {}),
        ...(at === undefined ? {} : { startedAt: at })
      }
    ]
  }
  const state = shellTerminalState(metadata)
  return state ? [settledShell(metadata.shellID, state, at)] : []
}

// Settles a tracked wake-pinned shell when OpenCode's completion notice arrives, instead of
// waiting for the next reactive wake to downgrade it to unverifiable.
export function openCodeShellNotification(
  method: string,
  params: unknown,
  at: number
): AcpDialectNotification | undefined {
  if (method !== 'session/update') {
    return undefined
  }
  const update = isRecord(params) && isRecord(params.update) ? params.update : undefined
  const meta = update?.sessionUpdate === 'session_info_update' ? update._meta : undefined
  if (!isRecord(meta) || !Object.hasOwn(meta, SHELL_NOTICE_META)) {
    return undefined
  }
  const notice = shellNoticeSchema.safeParse(meta[SHELL_NOTICE_META]).data
  if (!notice) {
    return { disposition: 'ignore' }
  }
  const state = shellTerminalState({ ...notice, status: notice.state })
  return state
    ? {
        disposition: 'map',
        backgroundTasks: [{ taskId: notice.shellID, state, knownOnly: true, settledAt: at }]
      }
    : { disposition: 'ignore' }
}

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpBackgroundTaskUpdate } from './acp-dialect'

// OpenCode v2 reports background shells as completed calls with running metadata and no end notice.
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
const FAILED_SHELL_STATUSES = new Set(['failed', 'timeout'])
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

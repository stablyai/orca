import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isDshShellToolName, type DshParsedJobUpdate } from '#shared/dsh-background-job-state'
import {
  parseDshCompletionNoticeText,
  parseDshJobKillResult,
  parseDshJobListResult,
  parseDshJobNotificationPayload,
  parseDshJobOutputResult,
  parseDshShellBackgroundStart
} from '#shared/dsh-background-jobs'
import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpBackgroundTaskUpdate, AcpDialectNotification } from './acp-dialect'

const userTextChunkSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionUpdate: z.literal('user_message_chunk'),
    content: z.object({
      type: z.literal('text'),
      text: z.string()
    })
  })
)

function toolUpdateText(update: ToolCallUpdate): string | undefined {
  const parts = update.content?.flatMap((block) =>
    block.type === 'content' && block.content.type === 'text' ? [block.content.text] : []
  )
  if (parts?.length) {
    return parts.join('\n')
  }
  return typeof update.rawOutput === 'string' ? update.rawOutput : undefined
}

function toAcpUpdate(
  parsed: DshParsedJobUpdate,
  parentToolUseId?: string
): AcpBackgroundTaskUpdate {
  return {
    ...parsed,
    ...(parentToolUseId === undefined ? {} : { parentToolUseId })
  }
}

export function dshToolBackgroundTasks(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem,
  at?: number
): AcpBackgroundTaskUpdate[] {
  if (update.status !== 'completed') {
    return []
  }
  const toolName = (tool.name || update.name || update.title || '').trim().toLowerCase()
  const input = tool.input ?? update.rawInput
  const text = toolUpdateText(update)
  if (isDshShellToolName(toolName)) {
    const started = parseDshShellBackgroundStart(toolName, input, text, update.rawOutput, at)
    return started ? [toAcpUpdate(started, update.toolCallId)] : []
  }
  if (toolName === 'job_output') {
    const output = parseDshJobOutputResult(input, text, update.rawOutput, at)
    return output ? [toAcpUpdate(output)] : []
  }
  if (toolName === 'job_list') {
    return parseDshJobListResult(text, update.rawOutput, at).map((entry) => toAcpUpdate(entry))
  }
  if (toolName === 'job_kill') {
    const killed = parseDshJobKillResult(input, text, update.rawOutput, at)
    return killed ? [toAcpUpdate(killed)] : []
  }
  return []
}

export function dshBackgroundTaskNotification(
  method: string,
  params: unknown,
  at: number
): AcpDialectNotification | undefined {
  const canonical = method.startsWith('_') ? method.slice(1) : method
  const direct = parseDshJobNotificationPayload(canonical, params, at)
  if (direct) {
    const toolCallId =
      typeof params === 'object' &&
      params !== null &&
      'toolCallId' in params &&
      typeof params.toolCallId === 'string' &&
      params.toolCallId.trim().length > 0
        ? params.toolCallId.trim()
        : undefined
    return {
      disposition: 'map',
      opensWakeTurn: false,
      backgroundTasks: [toAcpUpdate(direct, toolCallId)]
    }
  }
  if (method !== 'session/update') {
    return undefined
  }
  const envelope = acpNotificationEnvelopeSchema.safeParse(params)
  if (!envelope.success) {
    return undefined
  }
  const userChunk = userTextChunkSchema.safeParse(envelope.data.update)
  if (!userChunk.success) {
    return undefined
  }
  const noticed = parseDshCompletionNoticeText(userChunk.data.content.text, at)
  if (!noticed) {
    return undefined
  }
  return {
    disposition: 'map',
    ...(envelope.data._meta?.isReplay === true ? { replay: true } : {}),
    opensWakeTurn: false,
    backgroundTasks: [toAcpUpdate(noticed)]
  }
}

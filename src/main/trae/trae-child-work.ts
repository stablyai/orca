import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import { readAcpSessionEvent } from '../acp/protocol/acp-session-events'

const childSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    update: z.looseObject({ sessionUpdate: z.string(), messageId: z.string().optional() }),
    _meta: z.looseObject({
      traex: z.looseObject({
        type: z.literal('subagent_child'),
        parentThreadId: z.string(),
        childThreadId: z.string()
      })
    })
  })
)

export const traeChildNotification: NonNullable<AcpDialect['notification']> = (method, params) => {
  if (method !== 'session/update') {
    return undefined
  }
  const parsed = childSchema.safeParse(params)
  if (!parsed.success) {
    return undefined
  }
  const { childThreadId: agentId, parentThreadId: rootSessionId } = parsed.data._meta.traex
  const event = readAcpSessionEvent({
    sessionId: rootSessionId,
    update: {
      ...parsed.data.update,
      ...(parsed.data.update.messageId
        ? { messageId: `${agentId}:${parsed.data.update.messageId}` }
        : {})
    }
  })
  return event?.kind === 'known'
    ? { disposition: 'map', child: { rootSessionId, agentId, update: event.notification } }
    : { disposition: 'ignore' }
}

const subagentSchema = lazyZodSchema(() =>
  z.looseObject({
    traex: z.looseObject({
      type: z.literal('subagent_control'),
      action: z.string(),
      childThreadId: z.string(),
      agentNickname: z.string().optional()
    })
  })
)

export const traeToolSubagents: NonNullable<AcpDialect['toolSubagents']> = (update) => {
  const parsed = subagentSchema.safeParse(update._meta)
  if (!parsed.success || parsed.data.traex.action !== 'spawn_agent') {
    return []
  }
  const child = parsed.data.traex
  if (update.status === 'failed') {
    return [{ id: child.childThreadId, state: 'failed' }]
  }
  return [
    {
      id: child.childThreadId,
      state: 'working',
      ...(child.agentNickname ? { label: child.agentNickname } : {})
    }
  ]
}

const processSchema = lazyZodSchema(() =>
  z.looseObject({
    process_id: z.string().min(1),
    status: z.enum(['backgrounded', 'completed']),
    stdout: z.string().optional(),
    stderr: z.string().optional(),
    exit_code: z.number().int().optional(),
    command: z.array(z.string()).optional()
  })
)

export const traeToolBackgroundTasks: NonNullable<AcpDialect['toolBackgroundTasks']> = (update) => {
  const parsed = processSchema.safeParse(update.rawOutput)
  if (!parsed.success) {
    return []
  }
  const process = parsed.data
  return [
    {
      taskId: process.process_id,
      state:
        process.status === 'backgrounded'
          ? 'working'
          : process.exit_code === 0
            ? 'done'
            : 'blocked',
      kind: 'command',
      parentToolUseId: update.toolCallId,
      ...(process.command ? { fallbackLabel: process.command.join(' ') } : {}),
      ...(process.status === 'completed'
        ? { summary: process.stdout ?? '', error: process.stderr ?? '' }
        : {})
    }
  ]
}

export const normalizeTraeToolUpdate: NonNullable<AcpDialect['normalizeToolUpdate']> = (update) => {
  const parsed = processSchema.safeParse(update.rawOutput)
  return parsed.success
    ? {
        ...update,
        rawOutput: { ...parsed.data, exitCode: parsed.data.exit_code }
      }
    : update
}

// Map local Antigravity subagent and Swarm worker reports onto Orca's shared child-session path.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work'
import { normalizeChildWorkText } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import { readAcpSessionEvent } from '../protocol/acp-session-events'
import type { AcpDialectNotification } from './acp-dialect'

export const ANTIGRAVITY_CHILD_UPDATE_METHOD = 'antigravity/session/child_update'

const CHILD_CONVERSATION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const idSchema = lazyZodSchema(() => z.string().trim().min(1))
const tokenCountSchema = lazyZodSchema(() => z.number().int().nonnegative())

const rootChildToolSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: idSchema,
    update: z.looseObject({
      sessionUpdate: z.enum(['tool_call', 'tool_call_update']),
      toolCallId: idSchema
    }),
    _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish().catch(undefined)
  })
)

/** agy acp prefixes child-conversation toolCallIds on the root session with `<childUuid>:`. */
export function antigravityChildToolAgentId(
  rootSessionId: string,
  toolCallId: string
): string | undefined {
  const colon = toolCallId.indexOf(':')
  if (colon <= 0 || colon === toolCallId.length - 1) {
    return undefined
  }
  const agentId = toolCallId.slice(0, colon)
  return agentId.toLowerCase() !== rootSessionId.toLowerCase() &&
    CHILD_CONVERSATION_UUID.test(agentId)
    ? agentId
    : undefined
}

const childBaseSchema = lazyZodSchema(() =>
  z.looseObject({
    rootSessionId: idSchema,
    childSessionId: idSchema,
    label: z.string().optional().catch(undefined)
  })
)

const reportSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    childBaseSchema.extend({
      type: z.literal('status'),
      state: z.enum(['working', 'idle', 'completed', 'failed', 'stopped']),
      started: z.boolean().optional(),
      tokens: tokenCountSchema.optional(),
      error: z.string().optional().catch(undefined)
    }),
    childBaseSchema.extend({
      type: z.literal('update'),
      update: z.looseObject({ sessionUpdate: z.string() })
    })
  ])
)

export function antigravityChildUpdate(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  if (method === 'session/update') {
    if (
      typeof params !== 'object' ||
      params === null ||
      !('update' in params) ||
      typeof params.update !== 'object' ||
      params.update === null ||
      !('sessionUpdate' in params.update) ||
      (params.update.sessionUpdate !== 'tool_call' &&
        params.update.sessionUpdate !== 'tool_call_update') ||
      !('toolCallId' in params.update) ||
      typeof params.update.toolCallId !== 'string' ||
      !params.update.toolCallId.includes(':')
    ) {
      return undefined
    }
    const parsed = rootChildToolSchema.safeParse(params)
    if (!parsed.success) {
      return undefined
    }
    const { sessionId, update, _meta } = parsed.data
    const agentId = antigravityChildToolAgentId(sessionId, update.toolCallId)
    if (!agentId) {
      return undefined
    }
    const event = readAcpSessionEvent(params)
    return event?.kind === 'known'
      ? {
          disposition: 'map',
          ...(_meta?.isReplay === true ? { replay: true } : {}),
          child: { rootSessionId: sessionId, agentId, updateOnly: true, update: event.notification }
        }
      : undefined
  }
  if (method !== ANTIGRAVITY_CHILD_UPDATE_METHOD) {
    return undefined
  }
  const parsed = reportSchema.safeParse(params)
  if (!parsed.success) {
    return { disposition: 'ignore' }
  }
  const report = parsed.data
  const label = report.label?.trim()
  const identity = {
    rootSessionId: report.rootSessionId,
    agentId: report.childSessionId,
    ...(label ? { label } : {})
  }
  if (report.type === 'status') {
    const state: NativeChatSubagentState = report.state
    const error =
      state === 'failed'
        ? normalizeChildWorkText(report.error, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
        : undefined
    return {
      disposition: 'map',
      child: {
        ...identity,
        state,
        ...(report.started === true ? { started: true as const } : {}),
        ...(report.tokens !== undefined && report.tokens > 0 ? { tokens: report.tokens } : {}),
        ...(error ? { error } : {})
      }
    }
  }
  const event = readAcpSessionEvent({
    sessionId: report.rootSessionId,
    update: report.update
  })
  return event?.kind === 'known'
    ? { disposition: 'map', child: { ...identity, update: event.notification } }
    : { disposition: 'ignore' }
}

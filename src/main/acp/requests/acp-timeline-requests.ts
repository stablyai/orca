import { z } from 'zod'
import type { BoundedMap } from '../../../shared/collections/bounded-map'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  formatToolInput,
  truncateToolDetail
} from '../../../shared/native-chat/tools/native-chat-tool-summary'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  pendingAcpResolution,
  type AcpDialect,
  type AcpRequestPresentation
} from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpToolTimeline } from '../timeline/acp-tool-timeline'
import type { AcpSteerReadRequest } from '../turns/acp-steer-read-point'
import { AcpRpcError } from '../transport/acp-errors'
import { ACP_FORM_ELICITATION_METHOD, acpFormElicitationPresentation } from './acp-form-elicitation'
import { acpUrlElicitationPresentation, isAcpUrlElicitation } from './acp-url-elicitation'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  isAgentJournalPromptIntent
} from '../../../shared/agent-session/journal/agent-session-journal-types'

export type AcpPermissionContext = Partial<
  Record<'name' | 'title' | 'kind' | 'input' | 'content' | 'locations', string>
>

export function acpPermissionContext(
  call: ToolCallUpdate,
  previous?: AcpPermissionContext
): AcpPermissionContext {
  const text = (value?: string | null) => truncateToolDetail(value?.trim() ?? '')
  const input = text(formatToolInput(call.rawInput))
  const content = call.content?.map((block) => {
    if (block.type === 'diff') {
      return block.path
    }
    return block.type === 'content' && block.content.type === 'text' ? block.content.text : ''
  })
  const paths = call.locations?.map(({ path, line }) => (line == null ? path : `${path}:${line}`))
  return {
    name: text(call.name) || previous?.name,
    title: text(call.title) || previous?.title,
    kind: text(call.kind) || previous?.kind,
    input: input && input !== '{}' && input !== '[]' ? input : previous?.input,
    content: text(content?.filter(Boolean).join('\n')) || previous?.content,
    locations: text(paths?.join('\n')) || previous?.locations
  }
}

export function acpPermissionPresentation(
  params: unknown,
  description?: string,
  permissions?: BoundedMap<string, AcpPermissionContext>
): AcpRequestPresentation {
  // Runtime parsing already reported dropped fields.
  const request = readAcpPermissionRequest(params, () => {})
  if (!request) {
    throw new AcpRpcError(-32602, 'Invalid ACP permission request')
  }
  const { toolCall, options } = request
  const previous = permissions?.get(toolCall.toolCallId)
  const { name, title, kind, input, content, locations } = acpPermissionContext(toolCall, previous)
  const toolName = name || title || kind
  const detail = [...new Set([input, content, locations].filter(Boolean))].join('\n')
  return {
    body: {
      kind: 'approval',
      title: title || toolName || 'Permission requested',
      ...(toolName ? { toolName } : {}),
      ...(description ? { description } : {}),
      detail: truncateToolDetail(detail) || null,
      options: options.map((option) => ({
        id: option.optionId,
        label: option.name,
        ...(isAgentJournalPromptIntent(option.kind) ? { intent: option.kind } : {})
      })),
      resolution: pendingAcpResolution
    },
    reply: (response) => {
      if (response === null) {
        return { outcome: { outcome: 'cancelled' } }
      }
      if (
        response.kind !== 'option' ||
        !options.some((option) => option.optionId === response.optionId)
      ) {
        throw new AcpRpcError(-32602, 'Permission answer must select an offered option')
      }
      return { outcome: { outcome: 'selected', optionId: response.optionId } }
    }
  }
}

const requestSessionSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish().catch(undefined)
  })
)
const UNADVERTISED_CLIENT_METHOD = /^(?:fs|terminal)\//
const requestToolSchema = lazyZodSchema(() =>
  z.object({
    toolCallId: z.string().optional(),
    toolCall: z.object({ toolCallId: z.string() }).optional()
  })
)

/** What a card shows the steer read point: a question, or a permission for a tool call. Null for
 *  a card that is not this session's own agent's: another session's, a sessionless one, a child
 *  agent's. A question counts before any tool call id is looked at. */
export function acpSteerReadRequest(
  method: string,
  params: unknown,
  { presentation }: { presentation?: AcpRequestPresentation },
  options: { sessionId: string; dialect: AcpDialect }
): AcpSteerReadRequest | null {
  const session = requestSessionSchema.safeParse(params)
  if (!presentation || !session.success || session.data.sessionId !== options.sessionId) {
    return null
  }
  // A replayed card is history, as the notification path treats it.
  if (session.data._meta?.isReplay === true) {
    return null
  }
  const tool = requestToolSchema.safeParse(params)
  const callId = tool.success ? (tool.data.toolCall?.toolCallId ?? tool.data.toolCallId) : undefined
  if (callId && options.dialect.toolCallAgentId?.(options.sessionId, callId)) {
    return null
  }
  if (presentation.body.kind === 'question') {
    return { kind: 'question' }
  }
  return method === 'session/request_permission' && callId
    ? { kind: 'permission', toolCallId: callId }
    : null
}

export function translateAcpRequest(
  method: string,
  params: unknown,
  id: string | number,
  options: {
    sessionId: string
    dialect: AcpDialect
    tools: AcpToolTimeline
    permissions: BoundedMap<string, AcpPermissionContext>
  }
): {
  events: ProviderTimelineEvent[]
  presentation?: AcpRequestPresentation
  settled?: { reply: unknown }
} {
  const session = requestSessionSchema.safeParse(params)
  const sessionless = options.dialect.sessionlessRequests?.includes(method) && !session.success
  if (!sessionless && (!session.success || session.data.sessionId !== options.sessionId)) {
    throw new AcpRpcError(-32602, 'ACP request belongs to an unknown session')
  }
  const tool = requestToolSchema.safeParse(params)
  const callId = tool.success ? (tool.data.toolCall?.toolCallId ?? tool.data.toolCallId) : undefined
  const childAgentId = callId
    ? options.dialect.toolCallAgentId?.(options.sessionId, callId)
    : undefined
  const producer = childAgentId
    ? { producer: { agentId: childAgentId, producerKind: 'agent' as const } }
    : {}
  const join = childAgentId
    ? {
        thread: options.sessionId,
        scope: AGENT_JOURNAL_THREAD_SCOPE,
        scopeItems: [`tool:${callId}`]
      }
    : { thread: options.sessionId, ...(callId ? options.tools.join(callId) : {}) }
  const settlement =
    method === 'session/request_permission'
      ? undefined
      : options.dialect.settleRequest?.(method, params)
  if (settlement) {
    const plan = settlement.plan
    return {
      settled: { reply: settlement.reply },
      events:
        plan === undefined
          ? []
          : [
              {
                type: 'item.update',
                // Request ids restart with each process; a tool call id names this plan alone.
                item: `${method}:${callId ?? JSON.stringify(id)}`,
                body: {
                  kind: 'status',
                  presentation: 'plan-document',
                  text: plan
                },
                join,
                ...producer
              }
            ]
    }
  }
  const presentation =
    options.dialect.request?.(method, params) ??
    (method === 'session/request_permission'
      ? acpPermissionPresentation(params, undefined, options.permissions)
      : undefined) ??
    (method === ACP_FORM_ELICITATION_METHOD
      ? isAcpUrlElicitation(params)
        ? acpUrlElicitationPresentation(params)
        : acpFormElicitationPresentation(params)
      : undefined)
  if (!presentation) {
    // OpenCode 1.x repeats completed writes through unadvertised client methods; omit their rows.
    if (UNADVERTISED_CLIENT_METHOD.test(method)) {
      return { events: [] }
    }
    return {
      events: [
        {
          type: 'provider.frame',
          frameKind: `request:${method}`,
          payload: params,
          join,
          ...producer
        }
      ]
    }
  }
  return {
    presentation,
    events: [
      {
        type: 'request.open',
        request: `${method}:${JSON.stringify(id)}`,
        body: presentation.body,
        join,
        ...producer,
        // The live exchange ends only by answer or withdrawal, not with the turn that shows it.
        outlivesTurn: true
      }
    ]
  }
}

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpAgentConnectionOptions } from '../../acp/process/acp-agent-connection'
import { answerAcpPermission } from '../../acp/protocol/acp-permission-requests'
import { ACP_FORM_ELICITATION_METHOD } from '../../acp/requests/acp-form-elicitation'
import type { OpenCodeServerHttp } from './opencode-server-http'

const permission = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    action: z.string(),
    resources: z.array(z.string()),
    metadata: z.unknown(),
    source: z.object({ id: z.string() }).optional()
  })
)

const formRequest = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    sessionID: z.string(),
    title: z.string(),
    fields: z.array(
      z.looseObject({
        key: z.string(),
        type: z.string(),
        title: z.string().optional(),
        description: z.string().optional(),
        required: z.boolean().optional()
      })
    )
  })
)

type Pending = {
  id: string
  signal: AbortSignal
  options: AcpAgentConnectionOptions
  http: OpenCodeServerHttp
}

export async function externalOpenCodePermission(context: Pending, value: unknown) {
  const request = permission.safeParse(value)
  if (!request.success) {
    return
  }
  const { id, action, resources, source, metadata } = request.data
  const outcome = (
    await answerAcpPermission(
      {
        sessionId: context.id,
        toolCall: {
          toolCallId: source?.id ?? id,
          title: action,
          rawInput: metadata,
          content: resources.length
            ? [{ type: 'content', content: { type: 'text', text: resources.join('\n') } }]
            : []
        },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
        ]
      },
      { id, signal: context.signal },
      context.options.onPermission,
      () => {}
    )
  ).outcome
  if (outcome.outcome === 'selected' && !context.signal.aborted) {
    await context.http.json(
      'POST',
      `/api/session/${context.id}/permission/${encodeURIComponent(id)}/reply`,
      {
        decision: outcome.optionId
      }
    )
  }
}

export async function externalOpenCodeForm(context: Pending, value: unknown) {
  const parsed = formRequest.safeParse(value)
  if (!parsed.success || parsed.data.sessionID !== context.id || !context.options.onRequest) {
    return
  }
  const { id, title, fields } = parsed.data
  const properties: Record<string, unknown> = Object.create(null)
  const required: string[] = []
  for (const field of fields) {
    const entries = z
      .array(z.object({ value: z.string(), label: z.string().optional() }))
      .safeParse(field.options).data
    const choice = entries?.map(({ value, label }) => ({ const: value, title: label ?? value }))
    if (!['string', 'boolean', 'multiselect'].includes(field.type)) {
      return
    }
    properties[field.key] = {
      type: field.type === 'multiselect' ? 'array' : field.type,
      title: field.title,
      description: field.description,
      ...(field.type === 'multiselect'
        ? { items: { anyOf: choice } }
        : choice
          ? { oneOf: choice }
          : {})
    }
    if (field.required) {
      required.push(field.key)
    }
  }
  const result = await context.options.onRequest(
    ACP_FORM_ELICITATION_METHOD,
    {
      mode: 'form',
      message: title,
      sessionId: context.id,
      requestedSchema: { type: 'object', properties, required }
    },
    { id, signal: context.signal }
  )
  if (context.signal.aborted) {
    return
  }
  const response = z
    .object({ action: z.string(), content: z.looseObject({}).optional() })
    .safeParse(result)
  const formPath = `/api/session/${context.id}/form/${encodeURIComponent(id)}`
  if (response.data?.action === 'accept' && response.data.content) {
    await context.http.json('POST', `${formPath}/reply`, { answer: response.data.content })
  } else if (response.data?.action === 'decline') {
    await context.http.json('DELETE', formPath)
  }
}

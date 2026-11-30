import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ContentBlock, SessionUpdate } from '../../acp/generated/acp-protocol.generated'

export const openCodeServerModel = lazyZodSchema(() =>
  z.object({
    providerID: z.string(),
    id: z.string(),
    variant: z.string().optional()
  })
)

export const openCodeServerSession = lazyZodSchema(() =>
  z.object({
    id: z.string().regex(/^ses[A-Za-z0-9_-]+$/),
    location: z.object({ directory: z.string() }),
    model: openCodeServerModel.optional(),
    agent: z.string().optional()
  })
)

export const openCodeServerEvent = lazyZodSchema(() =>
  z.object({
    type: z.string(),
    data: z.looseObject({ sessionID: z.string().optional() })
  })
)

export const openCodeMessage = lazyZodSchema(() =>
  z.looseObject({
    id: z.string(),
    time: z.object({ created: z.number() }).optional(),
    type: z.string(),
    text: z.string().optional(),
    content: z.array(z.looseObject({ type: z.string() })).optional()
  })
)

export function openCodeModelId(model: z.infer<typeof openCodeServerModel>): string {
  return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ''}`
}

export function openCodePromptInput(prompt: readonly ContentBlock[]) {
  const text: string[] = []
  const files: { uri: string; name?: string }[] = []
  for (const block of prompt) {
    if (block.type === 'text') {
      text.push(block.text)
    } else if (block.type === 'image') {
      files.push({ uri: `data:${block.mimeType};base64,${block.data}` })
    } else if (block.type === 'resource_link') {
      files.push({ uri: block.uri, name: block.name })
    } else {
      throw new Error('The OpenCode server cannot accept this content type')
    }
  }
  return { text: text.join('\n'), ...(files.length ? { files } : {}) }
}

export function openCodeMessageText(
  type: 'user' | 'text' | 'reasoning',
  messageId: string,
  text: string,
  ordinal = 0
): SessionUpdate {
  return {
    sessionUpdate:
      type === 'user'
        ? 'user_message_chunk'
        : type === 'reasoning'
          ? 'agent_thought_chunk'
          : 'agent_message_chunk',
    messageId: type === 'reasoning' ? `${messageId}:reasoning:${ordinal}` : messageId,
    content: { type: 'text', text }
  }
}

function toolOutput(value: unknown): string {
  const output = z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .safeParse(value)
  return output.success
    ? output.data
        .flatMap((item) => (item.type === 'text' && item.text ? [item.text] : []))
        .join('\n')
    : ''
}

export function openCodeToolResult(
  id: string,
  status: 'completed' | 'failed',
  content: unknown,
  rawOutput: unknown
): SessionUpdate {
  const output = toolOutput(content)
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId: id,
    status,
    rawOutput: { output, metadata: rawOutput },
    ...(output ? { content: [{ type: 'content', content: { type: 'text', text: output } }] } : {})
  }
}

export function openCodeHistoryUpdates(message: z.infer<typeof openCodeMessage>): SessionUpdate[] {
  if (message.type === 'user' && message.text !== undefined) {
    return [openCodeMessageText('user', message.id, message.text)]
  }
  if (message.type !== 'assistant') {
    return []
  }
  const updates: SessionUpdate[] = []
  const textSegments: string[] = []
  for (const [index, part] of (message.content ?? []).entries()) {
    if (part.type === 'text' && typeof part.text === 'string') {
      textSegments.push(part.text)
    } else if (part.type === 'reasoning' && typeof part.text === 'string') {
      updates.push(openCodeMessageText('reasoning', message.id, part.text, index))
    } else if (part.type === 'tool') {
      const tool = z
        .object({
          id: z.string(),
          name: z.string(),
          state: z.looseObject({ status: z.string(), input: z.unknown() })
        })
        .safeParse(part)
      if (tool.success) {
        const { id, name, state } = tool.data
        updates.push({
          sessionUpdate: 'tool_call',
          toolCallId: id,
          title: name,
          kind: 'other',
          status: 'in_progress',
          rawInput: state.input
        })
        if (state.status === 'completed' || state.status === 'error') {
          updates.push(
            openCodeToolResult(
              id,
              state.status === 'completed' ? 'completed' : 'failed',
              state.content,
              state.metadata
            )
          )
        }
      }
    }
  }
  if (textSegments.length > 0) {
    updates.push(openCodeMessageText('text', message.id, textSegments.join('')))
  }
  return updates
}

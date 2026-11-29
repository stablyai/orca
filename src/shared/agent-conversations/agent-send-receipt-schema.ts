import * as z from 'zod'
import type {
  AgentSendChatTarget,
  AgentSendReceipt,
  AgentSendResult
} from './agent-conversation-contracts'

const chatTarget: z.ZodType<AgentSendChatTarget> = z.object({
  sessionId: z.string().min(1),
  operationId: z.string().min(1),
  fingerprint: z.string().min(1),
  epoch: z.string().min(1),
  fence: z.number()
})

/** What a send saves on its pending receipt before it calls the chat. */
export const agentSendCheckpointSchema = z.object({
  v: z.literal(1),
  kind: z.literal('chat'),
  orcaSessionId: z.string().min(1),
  chat: chatTarget
})
export type AgentSendCheckpoint = z.infer<typeof agentSendCheckpointSchema>

const receipt: z.ZodType<AgentSendReceipt> = agentSendCheckpointSchema.extend({
  requestId: z.string().min(1),
  delivery: z.enum(['admitted_queued', 'admitted_submitted'])
})

/** A completed send's stored answer. Not strict: the executor adds its own `mutation` field. */
export const agentSendResultSchema: z.ZodType<AgentSendResult> = z.union([
  z.object({ status: z.literal('accepted'), receipt }),
  z.object({ status: z.literal('refused'), code: z.string(), message: z.string() })
])

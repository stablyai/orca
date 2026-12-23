import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { AgentSendResult } from './agent-conversation-contracts'

function checkpointShape() {
  return z.object({
    v: z.literal(1),
    kind: z.literal('chat'),
    orcaSessionId: z.string().min(1),
    chat: z.object({
      sessionId: z.string().min(1),
      operationId: z.string().min(1),
      fingerprint: z.string().min(1),
      commandFingerprint: z.string().min(1).optional(),
      epoch: z.string().min(1),
      fence: z.number(),
      /** `agent steer` only: the one turn the message may join. */
      liveTurnId: z.string().min(1).optional()
    })
  })
}

/** What a send saves on its pending receipt before it calls the chat. */
export const agentSendCheckpointSchema = lazyZodSchema(checkpointShape)
export type AgentSendCheckpoint = z.infer<ReturnType<typeof checkpointShape>>

/** A completed send's stored answer. Not strict: the executor adds its own `mutation` field. */
export const agentSendResultSchema: z.ZodType<AgentSendResult> = lazyZodSchema(() =>
  z.union([
    z.object({
      status: z.literal('accepted'),
      receipt: checkpointShape().extend({
        requestId: z.string().min(1),
        delivery: z.enum(['admitted_queued', 'admitted_submitted'])
      })
    }),
    z.object({ status: z.literal('refused'), code: z.string(), message: z.string() })
  ])
)

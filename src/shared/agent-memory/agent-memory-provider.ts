import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const agentMemoryReferenceSchema = lazyZodSchema(() =>
  z.strictObject({
    providerId: z.string().min(1).max(100),
    id: z.string().min(1).max(200),
    revision: z.number().int().positive(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    storeId: z.string().min(1).max(200),
    indexSnapshot: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
export const agentMemorySearchSchema = lazyZodSchema(() =>
  z.strictObject({
    query: z.string().trim().min(1).max(500),
    minScore: z.number().finite().nonnegative().default(0),
    limit: z.number().int().min(1).max(50).default(10),
    cursor: z.string().min(1).max(4096).optional()
  })
)
export const agentMemoryReadSchema = lazyZodSchema(() =>
  z.strictObject({
    reference: agentMemoryReferenceSchema,
    startLine: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
    maxLines: z.number().int().min(1).max(200).default(100)
  })
)
export type AgentMemoryReference = z.infer<typeof agentMemoryReferenceSchema>
export type AgentMemorySearch = z.infer<typeof agentMemorySearchSchema>
export type AgentMemoryRead = z.infer<typeof agentMemoryReadSchema>

import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  MAX_CONTEXT_CATEGORIES,
  MAX_CONTEXT_CATEGORY_CHILDREN
} from '../../shared/agent-session/conversation-context/agent-session-context-usage'

const result = lazyZodSchema(() => {
  const tokens = z.number().int().nonnegative()
  const child = z.object({ name: z.string().min(1), id: z.string().optional(), tokens })
  const group = child.extend({
    children: z.array(child).max(MAX_CONTEXT_CATEGORY_CHILDREN).optional(),
    childrenRest: z.object({ count: tokens, tokens }).optional()
  })
  return z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ok'),
      total: tokens,
      input: tokens,
      cacheRead: tokens,
      model: z.string().min(1),
      windowTokens: z.number().int().positive(),
      groups: z.array(group).max(MAX_CONTEXT_CATEGORIES).nullable()
    }),
    z.object({ status: z.literal('unavailable'), missing: z.literal(true).optional() }),
    z.object({ status: z.literal('drift') })
  ])
})

export type AntigravityContextRead = z.infer<typeof result>

export function parseAntigravityContextRead(value: unknown): AntigravityContextRead | null {
  return result.safeParse(value).data ?? null
}

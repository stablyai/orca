// Grok stamps its live context length on each session/update and prompt result, and 0 when it has
// none (a turn that never sampled). response_completed usage is billing summed over server-side tool
// loops, so it can exceed the window; it stands in only for builds that never send the live count.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  AgentSessionContextUsage,
  AgentSessionContextUsed
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { acpUsedEstimate } from '../timeline/acp-context-usage'

const tokenCount = lazyZodSchema(() => z.number().int().nonnegative())
const responseSchema = lazyZodSchema(() =>
  z.looseObject({ sessionUpdate: z.literal('response_completed') })
)
const billedResponseSchema = lazyZodSchema(() =>
  z.object({
    usage: z.object({
      input_tokens: tokenCount,
      output_tokens: tokenCount.default(0),
      cache_read_input_tokens: tokenCount.default(0),
      cache_creation_input_tokens: tokenCount.default(0)
    })
  })
)
const liveContextSchema = lazyZodSchema(() =>
  z.looseObject({ totalTokens: z.number().int().positive() })
)

export function grokResponded(update: unknown): boolean {
  return responseSchema.safeParse(update).success
}

export function grokLiveContextUsage(
  meta: unknown,
  at: number
): AgentSessionContextUsage | undefined {
  const parsed = liveContextSchema.safeParse(meta)
  return parsed.success ? { used: acpUsedEstimate(parsed.data.totalTokens, at) } : undefined
}

export function grokBilledUsed(update: unknown, at: number): AgentSessionContextUsed | undefined {
  const parsed = billedResponseSchema.safeParse(update)
  if (!parsed.success) {
    return undefined
  }
  const { usage } = parsed.data
  return {
    kind: 'estimate',
    capturedAt: at,
    usage: {
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadInputTokens: usage.cache_read_input_tokens,
      cacheCreationInputTokens: usage.cache_creation_input_tokens
    }
  }
}

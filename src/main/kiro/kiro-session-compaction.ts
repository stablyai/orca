import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AcpCompactRequest } from '../acp/acp-dialects/acp-compact-request-dialect'
import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'

// Kiro's V3 engine refuses slash commands sent as prompt text and compacts only on this request,
// which answers once the compaction has finished.
export const KIRO_COMPACT_METHOD = '_kiro/session/compact'

// Summarizing a full context window takes far longer than an ordinary request.
const KIRO_COMPACT_TIMEOUT_MS = 10 * 60_000

const kiroExtensionMethodsSchema = lazyZodSchema(() =>
  z.looseObject({
    agentCapabilities: z.looseObject({
      _meta: z.looseObject({
        kiro: z.looseObject({ extensionMethods: z.array(z.string()).optional().catch(undefined) })
      })
    })
  })
)

const kiroCompactResponseSchema = lazyZodSchema(() =>
  z.looseObject({ success: z.boolean().optional().catch(undefined) })
)

/** The compaction request this engine serves, or null when it advertises no compaction method. */
export function kiroCompactRequest(
  initialized: InitializeResponse,
  sessionId: string
): { method: string; params: unknown; timeoutMs: number } | null {
  const methods =
    kiroExtensionMethodsSchema.safeParse(initialized).data?.agentCapabilities._meta.kiro
      .extensionMethods
  return methods?.includes(KIRO_COMPACT_METHOD)
    ? { method: KIRO_COMPACT_METHOD, params: { sessionId }, timeoutMs: KIRO_COMPACT_TIMEOUT_MS }
    : null
}

/** Kiro answers `success: false` without compacting, as it does while a turn is still running. */
export function kiroCompactionRefusal(result: unknown): string | undefined {
  return kiroCompactResponseSchema.safeParse(result).data?.success === false
    ? 'Kiro did not compact this chat'
    : undefined
}

export const KIRO_COMPACT_REQUEST: AcpCompactRequest = {
  request: kiroCompactRequest,
  refusal: kiroCompactionRefusal,
  unavailable: 'This Kiro release cannot compact a chat'
}

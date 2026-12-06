import { z } from 'zod'
import type { AcpInstructionsDelivery } from './acp-instructions'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const OrcaSystemPromptCapability = lazyZodSchema(() =>
  z.object({
    orca: z.object({ systemPrompt: z.object({ append: z.literal(true) }) })
  })
)

/** Whether a custom ACP server advertises `_meta.orca.systemPrompt.append` on initialize. */
export function orcaTakesSystemPrompt(initialized: InitializeResponse): boolean {
  return OrcaSystemPromptCapability.safeParse(initialized.agentCapabilities?._meta).success
}

/** Optional standing-instruction delivery for custom ACP agents: sent on `session/new` when the
 *  agent advertises support, and omitted without blocking launch otherwise. */
export const deliverOptionalAcpInstructions: AcpInstructionsDelivery = {
  eachStart: false,
  launch: async ({ text }) => ({
    sessionMeta: { orca: { systemPrompt: { append: text } } },
    takesSessionMeta: orcaTakesSystemPrompt,
    sessionMetaOptional: true
  })
}

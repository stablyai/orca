// A Grok that can't reach its model server still answers, with a short built-in list and no error.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'

// Only built-in rows name their levels "High Effort"; served rows say "High" and list their windows.
const builtInRowSchema = lazyZodSchema(() =>
  z.object({
    modelId: z.string().startsWith('grok-'),
    _meta: z.object({
      contextWindows: z.undefined().optional(),
      reasoningEfforts: z.array(z.object({ label: z.string().endsWith(' Effort') })).min(1)
    })
  })
)
const modelStateSchema = lazyZodSchema(() =>
  z.object({ modelState: z.object({ availableModels: z.array(z.unknown()) }) })
)

/** Whether Grok answered from its built-in rows, which say nothing about the account's models. */
export function isGrokOfflineModelList(initialized: InitializeResponse): boolean {
  const state = modelStateSchema.safeParse(initialized._meta)
  return (
    state.success &&
    state.data.modelState.availableModels.some((row) => builtInRowSchema.safeParse(row).success)
  )
}

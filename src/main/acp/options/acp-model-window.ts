import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ModelInfo } from '../generated/acp-protocol.generated'

// The ACP spec leaves `ModelInfo._meta` free-form; these are the keys agents use for a window.
// A physical ceiling (`max_context_window`) is not a window and never stands in for one.
const windowMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    contextWindow: z.number().int().positive().optional(),
    context_window: z.number().int().positive().optional(),
    contextLength: z.number().int().positive().optional(),
    context_length: z.number().int().positive().optional(),
    totalContextTokens: z.number().int().positive().optional(),
    total_context_tokens: z.number().int().positive().optional()
  })
)

/** Each model's window, keyed by the id the agent lists that model under. */
export type AcpModelWindowCatalog = ReadonlyMap<string, number>

/** The window an agent's own protocol metadata states for one model. */
export function acpProtocolModelWindow(model: ModelInfo | undefined): number | undefined {
  const parsed = windowMetaSchema.safeParse(model?._meta)
  if (!parsed.success) {
    return undefined
  }
  const meta = parsed.data
  return (
    meta.contextWindow ??
    meta.context_window ??
    meta.contextLength ??
    meta.context_length ??
    meta.totalContextTokens ??
    meta.total_context_tokens
  )
}

/**
 * The catalog's window for one listed model. Hermes lists a model as `provider:model` while its
 * catalog names the model alone, so each provider prefix is dropped in turn.
 */
export function acpCatalogModelWindow(
  catalog: AcpModelWindowCatalog | undefined,
  modelId: string
): number | undefined {
  if (!catalog) {
    return undefined
  }
  const exact = catalog.get(modelId)
  if (exact !== undefined) {
    return exact
  }
  let rest = modelId
  for (;;) {
    const separator = rest.indexOf(':')
    if (separator <= 0) {
      return undefined
    }
    rest = rest.slice(separator + 1)
    const window = catalog.get(rest)
    if (window !== undefined) {
      return window
    }
  }
}

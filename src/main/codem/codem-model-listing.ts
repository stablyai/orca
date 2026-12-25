import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { labelFromModelId } from '../../shared/agent-session/options/model-catalog/model-id-label'

// `codem model list --json` prints this without opening the TUI; the id is the only name the vendor
// gives a model, so the catalog label is derived from it.
export const CODEM_MODEL_LISTING_ARGS = ['model', 'list', '--json'] as const

const entrySchema = lazyZodSchema(() =>
  z.looseObject({
    model: z.string().min(1),
    selected: z.boolean().optional(),
    available: z.boolean().optional()
  })
)

const listingSchema = lazyZodSchema(() =>
  z.looseObject({
    default: z.array(entrySchema).optional(),
    custom: z.array(entrySchema).optional(),
    managed: z.array(entrySchema).optional()
  })
)

/** The vendor spells its own name CodeM, which a de-slugged id cannot recover. */
function codemModelLabel(id: string): string {
  return labelFromModelId(id).replace(/^Codem\b/, 'CodeM')
}

export function parseCodemModelListing(stdout: string): AgentSessionModelOption[] {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch {
    return []
  }
  const listing = listingSchema.safeParse(json)
  if (!listing.success) {
    return []
  }
  const models = new Map<string, AgentSessionModelOption>()
  for (const entry of [
    ...(listing.data.default ?? []),
    ...(listing.data.custom ?? []),
    ...(listing.data.managed ?? [])
  ]) {
    if (entry.available === false || models.has(entry.model)) {
      continue
    }
    models.set(entry.model, {
      id: entry.model,
      label: codemModelLabel(entry.model),
      isDefault: entry.selected === true,
      // Efforts are launch-time only: the ACP server has no `session/set_config_option`, so a level
      // picked after the launch could never reach the model.
      efforts: [],
      effortsKnown: false
    })
  }
  return [...models.values()]
}

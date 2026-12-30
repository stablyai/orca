import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

const listingSchema = lazyZodSchema(() =>
  z.object({
    result: z.object({
      models: z.array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1),
          is_default: z.boolean().optional(),
          efforts: z.array(z.string().min(1)).optional(),
          default_effort: z.string().min(1).optional()
        })
      )
    })
  })
)

export function parseDoubaoModelListing(stdout: string): AgentSessionModelOption[] {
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
  return listing.data.result.models.map((model) => ({
    id: model.id,
    label: model.name,
    isDefault: model.is_default === true,
    efforts: [],
    chatEfforts: model.efforts?.map((value) => ({
      value,
      label: value.charAt(0).toUpperCase() + value.slice(1)
    })),
    defaultEffort: model.default_effort
  }))
}

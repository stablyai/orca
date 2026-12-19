import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

const traeModels = lazyZodSchema(() =>
  z.array(
    z
      .object({
        name: z.string().trim().min(1),
        description: z.string().nullish()
      })
      .nullable()
      .catch(null)
  )
)

export function parseTraeModelListing(stdout: string): AgentSessionModelOption[] {
  const rows = traeModels.parse(JSON.parse(stdout))
  const models = new Map<string, AgentSessionModelOption>()
  for (const row of rows) {
    if (!row || models.has(row.name)) {
      continue
    }
    // ACP's model config option takes name, not config_name or backend_model.
    const { name, description } = row
    models.set(name, {
      id: name,
      label: name,
      ...(description ? { description } : {}),
      isDefault: false,
      efforts: [],
      effortsKnown: false
    })
  }
  return [...models.values()]
}

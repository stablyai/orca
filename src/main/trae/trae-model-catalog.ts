import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

const catalogRow = lazyZodSchema(() =>
  z.object({
    name: z.string().trim().min(1),
    config_name: z.string().trim().nullish(),
    description: z.string().nullish()
  })
)

export function parseTraeModelCatalog(stdout: string): AgentSessionModelOption[] {
  const parsed: unknown = JSON.parse(stdout)
  if (!Array.isArray(parsed)) {
    throw new Error('Trae returned an invalid model catalog')
  }
  const models = new Map<string, AgentSessionModelOption>()
  for (const row of parsed) {
    const result = catalogRow.safeParse(row)
    if (!result.success) {
      continue
    }
    const { name, config_name, description } = result.data
    const id = config_name || name
    if (!models.has(id)) {
      models.set(id, {
        id,
        label: name,
        ...(description ? { description } : {}),
        isDefault: false,
        efforts: [],
        effortsKnown: false
      })
    }
  }
  return [...models.values()]
}

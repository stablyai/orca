import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { isPlainRecord } from '#shared/validation/plain-record'

// The model config selector takes these names. Legacy model IDs can name different effort variants.
export function parseTraeModelListing(stdout: string): AgentSessionModelOption[] {
  let rows: unknown
  try {
    rows = JSON.parse(stdout)
  } catch {
    return []
  }
  if (!Array.isArray(rows)) {
    return []
  }
  const models = new Map<string, AgentSessionModelOption>()
  for (const row of rows) {
    if (!isPlainRecord(row) || typeof row.name !== 'string') {
      continue
    }
    const id = row.name.trim()
    if (!id || id.length > 256 || models.has(id)) {
      continue
    }
    const description = typeof row.description === 'string' ? row.description.trim() : ''
    models.set(id, {
      id,
      label: id,
      ...(description ? { description } : {}),
      isDefault: false,
      efforts: [],
      effortsKnown: false
    })
  }
  return [...models.values()]
}

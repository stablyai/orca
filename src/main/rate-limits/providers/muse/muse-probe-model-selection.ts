import { isRecord } from './muse-usage-response'

type ModelCandidate = {
  id: string
  rank: number
  cost: number
}

// Lower rank = lower subscription consumption (Muse Ember prioritized first).
const LOW_COST_MODEL_PATTERNS: readonly RegExp[] = [
  /\bember\b/i,
  /ember/i,
  /\bnano\b/i,
  /\bmini\b/i,
  /\blite\b/i,
  /\bflash\b/i,
  /\bhaiku\b/i,
  /\bfast\b/i,
  /\bsmall\b/i
]

function isDisallowedModel(entry: Record<string, unknown>): boolean {
  if (entry.available === false || entry.enabled === false || entry.subscription === false) {
    return true
  }
  if (entry.apiOnly === true || entry.metered === true || entry.contributorOnly === true) {
    return true
  }
  const billing = typeof entry.billing === 'string' ? entry.billing.toLowerCase() : ''
  const mode = typeof entry.mode === 'string' ? entry.mode.toLowerCase() : ''
  return (
    billing === 'api' ||
    billing === 'metered' ||
    billing === 'contributor' ||
    mode === 'contributor'
  )
}

function modelCostScore(entry: Record<string, unknown>): number {
  for (const key of ['costMultiplier', 'consumptionWeight', 'cost', 'tierRank']) {
    const value = entry[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      return value
    }
  }
  return Number.POSITIVE_INFINITY
}

function modelPatternRank(id: string, name: string): number {
  const haystack = `${id} ${name}`
  const idx = LOW_COST_MODEL_PATTERNS.findIndex((pattern) => pattern.test(haystack))
  return idx === -1 ? LOW_COST_MODEL_PATTERNS.length : idx
}

/** Picks the lowest-consumption available subscription model advertised by `muse serve`. */
export function selectLowestCostMuseSubscriptionModel(models: unknown): string | null {
  if (!Array.isArray(models) || models.length === 0) {
    return null
  }
  const candidates: ModelCandidate[] = []
  for (const item of models) {
    if (typeof item === 'string' && item.trim()) {
      const id = item.trim()
      candidates.push({
        id,
        rank: modelPatternRank(id, ''),
        cost: Number.POSITIVE_INFINITY
      })
      continue
    }
    if (!isRecord(item) || isDisallowedModel(item)) {
      continue
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) {
      continue
    }
    const name = typeof item.name === 'string' ? item.name : ''
    candidates.push({
      id,
      rank: modelPatternRank(id, name),
      cost: modelCostScore(item)
    })
  }
  if (candidates.length === 0) {
    return null
  }
  candidates.sort((left, right) => {
    if (left.cost !== right.cost) {
      return left.cost - right.cost
    }
    if (left.rank !== right.rank) {
      return left.rank - right.rank
    }
    return left.id.localeCompare(right.id)
  })
  return candidates[0].id
}

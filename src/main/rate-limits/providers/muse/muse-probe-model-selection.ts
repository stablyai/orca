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

const MUSE_SUBSCRIPTION_PROVIDER_RE = /^muse(?:[-_](?:code|subscription|everyday|pro|max))?$/i
const DISALLOWED_BILLING_TOKEN_RE =
  /(?<![a-z0-9])(?:api|metered|contributor|payg|pay[-_]?as[-_]?you[-_]?go)(?![a-z0-9])/i

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const DECIMAL_COST_RE = /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i

function readFiniteNonNegative(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!DECIMAL_COST_RE.test(trimmed)) {
      return null
    }
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function isDisallowedModel(
  entry: Record<string, unknown>,
  providerId: string,
  profileId: string
): boolean {
  if (entry.available === false || entry.enabled === false || entry.subscription === false) {
    return true
  }
  if (entry.apiOnly === true || entry.metered === true || entry.contributorOnly === true) {
    return true
  }
  const billing = readNonEmptyString(entry.billing).toLowerCase()
  const mode = readNonEmptyString(entry.mode).toLowerCase()
  if (
    billing === 'api' ||
    billing === 'metered' ||
    billing === 'contributor' ||
    mode === 'contributor'
  ) {
    return true
  }
  if (DISALLOWED_BILLING_TOKEN_RE.test(providerId) || DISALLOWED_BILLING_TOKEN_RE.test(profileId)) {
    return true
  }
  return false
}

function isConfirmedSubscriptionModel(
  entry: Record<string, unknown>,
  providerId: string,
  profileId: string
): boolean {
  const billing = readNonEmptyString(entry.billing).toLowerCase()
  if (entry.subscription === true || billing === 'subscription') {
    return true
  }
  if (billing && billing !== 'subscription') {
    return false
  }
  return (
    MUSE_SUBSCRIPTION_PROVIDER_RE.test(providerId) && !DISALLOWED_BILLING_TOKEN_RE.test(profileId)
  )
}

function parseModelCostObject(cost: Record<string, unknown>): number | null {
  for (const key of ['multiplier', 'consumptionWeight', 'weight', 'tierRank', 'relative']) {
    const direct = readFiniteNonNegative(cost[key])
    if (direct !== null) {
      return direct
    }
  }
  const input =
    readFiniteNonNegative(cost.input) ??
    readFiniteNonNegative(cost.inputPerMillion) ??
    readFiniteNonNegative(cost.prompt)
  const output =
    readFiniteNonNegative(cost.output) ??
    readFiniteNonNegative(cost.outputPerMillion) ??
    readFiniteNonNegative(cost.completion)
  if (input !== null || output !== null) {
    return (input ?? 0) + (output ?? 0)
  }
  return null
}

function modelCostScore(entry: Record<string, unknown>): number {
  for (const key of ['costMultiplier', 'consumptionWeight', 'tierRank']) {
    const value = readFiniteNonNegative(entry[key])
    if (value !== null) {
      return value
    }
  }
  const directCost = readFiniteNonNegative(entry.cost)
  if (directCost !== null) {
    return directCost
  }
  if (isRecord(entry.cost)) {
    const objectCost = parseModelCostObject(entry.cost)
    if (objectCost !== null) {
      return objectCost
    }
  }
  return Number.POSITIVE_INFINITY
}

function modelPatternRank(id: string, label: string): number {
  const haystack = `${id} ${label}`
  const idx = LOW_COST_MODEL_PATTERNS.findIndex((pattern) => pattern.test(haystack))
  return idx === -1 ? LOW_COST_MODEL_PATTERNS.length : idx
}

/**
 * Picks the lowest-consumption confirmed Muse subscription model from MSP `model/list`.
 * Decodes MSP 1.4 `ModelListResult` (`modelId`, `displayLabel`, `providerId`, `profileId`, `cost`)
 * and fails closed (`null`) if no eligible subscription model is confirmed.
 */
export function selectLowestCostMuseSubscriptionModel(catalogOrModels: unknown): string | null {
  let models: unknown
  let catalogProviderId = ''
  let catalogProfileId = ''

  if (Array.isArray(catalogOrModels)) {
    models = catalogOrModels
  } else if (isRecord(catalogOrModels)) {
    const source = readNonEmptyString(catalogOrModels.source)
    if (source === 'unresolvedCatalog') {
      return null
    }
    models = catalogOrModels.models
    catalogProviderId = readNonEmptyString(catalogOrModels.providerId)
    catalogProfileId = readNonEmptyString(catalogOrModels.profileId)
  } else {
    return null
  }

  if (!Array.isArray(models) || models.length === 0) {
    return null
  }

  const candidates: ModelCandidate[] = []
  for (const item of models) {
    if (!isRecord(item)) {
      continue
    }
    const providerId = readNonEmptyString(item.providerId) || catalogProviderId
    const profileId = readNonEmptyString(item.profileId) || catalogProfileId
    if (
      isDisallowedModel(item, providerId, profileId) ||
      !isConfirmedSubscriptionModel(item, providerId, profileId)
    ) {
      continue
    }
    const id = readNonEmptyString(item.modelId) || readNonEmptyString(item.id)
    if (!id) {
      continue
    }
    const label = readNonEmptyString(item.displayLabel) || readNonEmptyString(item.name)
    candidates.push({
      id,
      rank: modelPatternRank(id, label),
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

import { claudeRecord as record } from './claude-structured-item-translation'

function identifier(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null
}

function amount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function claudeListedCostCheckpoint(message: Record<string, unknown>): {
  costMicrousd: number | null
  model: string | null
} {
  const models = Array.isArray(message.modelUsage) ? null : record(message.modelUsage)
  const total = message.total_cost_usd
  if (!models || !amount(total)) {
    return { costMicrousd: null, model: null }
  }
  const entries = Object.values(models)
  if (entries.length === 0 || entries.length > 128) {
    return { costMicrousd: null, model: null }
  }
  let sum = 0
  const names = new Set<string>()
  for (const value of entries) {
    const usage = record(value)
    const model = identifier(usage?.canonicalModel)
    if (
      !model ||
      usage?.provider !== 'firstParty' ||
      usage.costBasis !== 'list' ||
      !amount(usage.costUSD)
    ) {
      return { costMicrousd: null, model: null }
    }
    names.add(model)
    sum += usage.costUSD
  }
  const usd = Math.max(total, sum)
  const costMicrousd = Math.ceil(usd * 1_000_000)
  if (
    !Number.isSafeInteger(costMicrousd) ||
    Math.abs(total - sum) > Math.max(0.000001, usd * 1e-9)
  ) {
    return { costMicrousd: null, model: null }
  }
  return { costMicrousd, model: names.size === 1 ? [...names][0]! : null }
}

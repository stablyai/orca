import { isVibeObject } from '../../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import type { MistralVibeUsageParsedEvent, MistralVibeUsageMetric } from './types'

export type VibeRates = { input: number | null; cached: number | null; output: number | null }
const rate = (value: unknown) =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER
    ? value
    : null

/** Vibe resolves aliases first. A shared model name is useful only when its rates agree. */
export function vibeModelPricing(models: unknown): Map<string, VibeRates | null> {
  const aliases = new Map<string, VibeRates | null>()
  const names = new Map<string, VibeRates | null>()
  const entries = Array.isArray(models)
    ? models.map((model) => [null, model] as const)
    : isVibeObject(models)
      ? Object.entries(models)
      : []
  for (const [key, model] of entries) {
    if (!isVibeObject(model)) {
      continue
    }
    const alias = key ?? model.alias ?? model.name
    if (
      typeof alias !== 'string' ||
      !alias ||
      (key && model.alias != null && model.alias !== key)
    ) {
      continue
    }
    const input = rate(model.input_price)
    const rates = {
      input,
      cached: model.cached_input_price === undefined ? input : rate(model.cached_input_price),
      output: rate(model.output_price)
    }
    aliases.set(alias, rates)
    if (typeof model.name === 'string') {
      names.set(
        model.name,
        names.has(model.name) ? commonVibeRates(names.get(model.name), rates) : rates
      )
    }
  }
  return new Map([...names, ...aliases])
}

export function commonVibeRates(
  a: VibeRates | null | undefined,
  b: VibeRates | null | undefined
): VibeRates | null {
  if (!a || !b) {
    return null
  }
  return {
    input: a.input === b.input ? a.input : null,
    cached: a.cached === b.cached ? a.cached : null,
    output: a.output === b.output ? a.output : null
  }
}

export function estimateVibeCost(event: MistralVibeUsageParsedEvent): MistralVibeUsageMetric {
  const rates = event.rates
  const cached = Math.min(event.inputTokens, event.cachedInputTokens)
  const input = event.inputTokens - cached
  return {
    estimatedCostUsd:
      (input * (rates?.input ?? 0) +
        cached * (rates?.cached ?? 0) +
        event.outputTokens * (rates?.output ?? 0)) /
      1_000_000,
    unpricedTokens:
      (rates?.input == null ? input : 0) +
      (rates?.cached == null ? cached : 0) +
      (rates?.output == null ? event.outputTokens : 0)
  }
}

export type CodexTokenRates = { input: number; cachedInput: number; output: number }
export type CodexModelPricing = CodexTokenRates & {
  /** Long-context rates apply to the entire request, including cached input and output. */
  longContext?: CodexTokenRates
  /** Fast price relative to standard for models before GPT-5.6; later ones are always 2. */
  fast?: number
}

export const LONG_CONTEXT_THRESHOLD_TOKENS = 272_000

export const MODEL_PRICING: Record<string, CodexModelPricing> = {
  'gpt-5': { input: 1.25, cachedInput: 0.125, output: 10 },
  'gpt-5.1': { input: 1.25, cachedInput: 0.125, output: 10 },
  'gpt-5.1-codex': { input: 1.25, cachedInput: 0.125, output: 10 },
  'gpt-5.1-codex-max': { input: 1.25, cachedInput: 0.125, output: 10 },
  'gpt-5.1-codex-mini': { input: 0.25, cachedInput: 0.025, output: 2 },
  'gpt-5.2': { input: 1.75, cachedInput: 0.175, output: 14 },
  'gpt-5.2-pro': { input: 21, cachedInput: 21, output: 168 },
  'gpt-5.2-codex': { input: 1.75, cachedInput: 0.175, output: 14 },
  'gpt-5.3': { input: 1.75, cachedInput: 0.175, output: 14 },
  'gpt-5.3-codex': { input: 1.75, cachedInput: 0.175, output: 14 },
  'gpt-5.3-codex-spark': { input: 1.75, cachedInput: 0.175, output: 14 },
  'gpt-5.4-mini': { input: 0.75, cachedInput: 0.075, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, cachedInput: 0.02, output: 1.25 },
  'gpt-5.4-pro': {
    input: 30,
    cachedInput: 30,
    output: 180,
    longContext: { input: 60, cachedInput: 60, output: 270 }
  },
  'gpt-5.4': {
    input: 2.5,
    cachedInput: 0.25,
    output: 15,
    fast: 2,
    longContext: { input: 5, cachedInput: 0.5, output: 22.5 }
  },
  'gpt-5.5-pro': {
    input: 30,
    cachedInput: 30,
    output: 180,
    longContext: { input: 60, cachedInput: 60, output: 270 }
  },
  'gpt-5.5': {
    input: 5,
    cachedInput: 0.5,
    output: 30,
    fast: 2.5,
    longContext: { input: 10, cachedInput: 1, output: 45 }
  },
  'gpt-5.6-sol': {
    input: 5,
    cachedInput: 0.5,
    output: 30,
    longContext: { input: 10, cachedInput: 1, output: 45 }
  },
  'gpt-5.6-terra': {
    input: 2,
    cachedInput: 0.2,
    output: 12,
    longContext: { input: 4, cachedInput: 0.4, output: 18 }
  },
  'gpt-5.6-luna': {
    input: 0.2,
    cachedInput: 0.02,
    output: 1.2,
    longContext: { input: 0.4, cachedInput: 0.04, output: 1.8 }
  },
  'gpt-6-astra': {
    input: 10,
    cachedInput: 1,
    output: 50,
    longContext: { input: 20, cachedInput: 2, output: 75 }
  },
  'gpt-6-sol': {
    input: 2,
    cachedInput: 0.2,
    output: 10,
    longContext: { input: 4, cachedInput: 0.4, output: 15 }
  },
  'gpt-6.1-sol': {
    input: 2,
    cachedInput: 0.1,
    output: 10,
    longContext: { input: 4, cachedInput: 0.2, output: 15 }
  },
  'gpt-6.1-terra': {
    input: 1,
    cachedInput: 0.05,
    output: 5,
    longContext: { input: 2, cachedInput: 0.1, output: 7.5 }
  },
  'gpt-6.2-astra': {
    input: 8,
    cachedInput: 0.4,
    output: 40,
    longContext: { input: 16, cachedInput: 0.8, output: 60 }
  },
  'gpt-6.2-sol': {
    input: 2,
    cachedInput: 0.1,
    output: 10,
    longContext: { input: 4, cachedInput: 0.2, output: 15 }
  },
  'gpt-6.3-astra': {
    input: 8,
    cachedInput: 0.4,
    output: 40,
    longContext: { input: 16, cachedInput: 0.8, output: 60 }
  },
  'gpt-6-luna': {
    input: 0.1,
    cachedInput: 0.01,
    output: 0.5,
    longContext: { input: 0.2, cachedInput: 0.02, output: 0.75 }
  }
}

/**
 * https://developers.openai.com/api/docs/pricing: from GPT-5.6 on, cache writes cost 1.25x input
 * and Fast 2x every rate. Older models have no published long-context Fast price.
 */
export function getCodexPriceFactors(pricingModel: string): {
  cacheWrite: number
  fast: number
  longContextFast: number
} {
  return /^gpt-5(\.[1-5])?(-|$)/.test(pricingModel)
    ? { cacheWrite: 1, fast: MODEL_PRICING[pricingModel].fast ?? 1, longContextFast: 1 }
    : { cacheWrite: 1.25, fast: 2, longContextFast: 2 }
}

export const CODEX_FAST_LABEL = ' (fast)'

/** The model as users see it; the Fast label only steers pricing. */
export function withoutFastLabel(model: string): string {
  return model.endsWith(CODEX_FAST_LABEL) ? model.slice(0, -CODEX_FAST_LABEL.length) : model
}

/** Fast turns (tier "priority") get their own label because they cost more than standard ones. */
export function labelCodexModelForTier(
  model: string | null,
  serviceTier: string | null | undefined
): string | null {
  if (serviceTier !== 'priority' && serviceTier !== 'fast') {
    return model
  }
  const pricingModel = normalizeModelForPricing(model)
  return pricingModel && getCodexPriceFactors(pricingModel).fast > 1
    ? `${model}${CODEX_FAST_LABEL}`
    : model
}

const REASONING_TIER_SUFFIXES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'auto', 'none']
const DATED_SNAPSHOT_SUFFIX = /-\d{4}-\d{2}-\d{2}$/
// Preserve model names ending in "-max"; only strip max/ultra inside parentheses.
const PARENTHESIZED_REASONING_TIERS = [...REASONING_TIER_SUFFIXES, 'max', 'ultra']

function stripParenthesizedReasoningTier(model: string): string | null {
  const match = model.match(/^(.*)\(([^()]*)\)$/)
  if (!match) {
    return model
  }
  const tier = match[2].trim().toLowerCase()
  if (!PARENTHESIZED_REASONING_TIERS.includes(tier)) {
    return null
  }
  return match[1].trim()
}

function stripDashReasoningTiers(model: string): string {
  let current = model
  for (let index = 0; index < 4; index++) {
    const suffix = REASONING_TIER_SUFFIXES.find((tier) => current.endsWith(`-${tier}`))
    if (!suffix) {
      return current
    }
    current = current.slice(0, -suffix.length - 1)
  }
  return current
}

/** These keep their price whatever `-suffix` follows; the longest known name wins. */
const MODEL_FAMILIES: ReadonlySet<string> = new Set([
  'gpt-5.1-codex-max',
  'gpt-5.1-codex-mini',
  'gpt-5.1-codex',
  'gpt-5.1',
  'gpt-5.2-pro',
  'gpt-5.2-codex',
  'gpt-5.2',
  'gpt-5.3-codex-spark',
  'gpt-5.3-codex',
  'gpt-5.3',
  'gpt-5.4-mini',
  'gpt-5.4-nano',
  'gpt-5.4-pro',
  'gpt-5.4',
  'gpt-5.5-pro',
  'gpt-5.5',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6.1-sol',
  'gpt-6-luna'
])

const LONGEST_FAMILY = Math.max(...[...MODEL_FAMILIES].map((name) => name.length))

/** Exact names only, so a future cheaper variant never gets their rates. */
const EXACT_MODELS: ReadonlyMap<string, string> = new Map([
  ['gpt-5', 'gpt-5'],
  ['gpt-5-codex', 'gpt-5'],
  ['gpt-5.6', 'gpt-5.6-sol'],
  ['gpt-6.1-terra', 'gpt-6.1-terra'],
  ['gpt-6.2-astra', 'gpt-6.2-astra'],
  ['gpt-6.2-sol', 'gpt-6.2-sol'],
  ['gpt-6.3-astra', 'gpt-6.3-astra']
])

export function normalizeModelForPricing(model: string | null): string | null {
  if (!model) {
    return null
  }
  const lower = stripParenthesizedReasoningTier(model.toLowerCase().trim())
  if (!lower) {
    return null
  }
  const name = stripDashReasoningTiers(lower).replace(DATED_SNAPSHOT_SUFFIX, '')
  // One more character than the longest family keeps the dash that may follow it.
  let family = name.slice(0, LONGEST_FAMILY + 1)
  while (!MODEL_FAMILIES.has(family)) {
    const dash = family.lastIndexOf('-')
    if (dash === -1) {
      return EXACT_MODELS.get(name) ?? null
    }
    family = family.slice(0, dash)
  }
  return family
}

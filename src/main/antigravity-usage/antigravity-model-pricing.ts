/** Public standard API reference prices (USD per 1M tokens) and Antigravity model ID helpers. */

type AntigravityTokenRates = {
  input: number
  cachedInput: number
  cacheWrite: number
  output: number
}

export type AntigravityModelPricing = AntigravityTokenRates & {
  longContext?: AntigravityTokenRates
}

/** Gemini Standard API long-context pricing threshold (>200k prompt tokens). */
export const ANTIGRAVITY_LONG_CONTEXT_THRESHOLD_TOKENS = 200_000

/**
 * Known public Standard API reference rates for models accessible via Antigravity.
 * Models without published API rates (such as internal preview / subscription-only codenames)
 * are intentionally omitted so cost estimates remain honest and surface `hasUnpricedModels`.
 */
export const ANTIGRAVITY_MODEL_PRICING: Record<string, AntigravityModelPricing> = {
  'gemini-2.5-pro': {
    input: 1.25,
    cachedInput: 0.125,
    cacheWrite: 1.25,
    output: 10,
    longContext: { input: 2.5, cachedInput: 0.25, cacheWrite: 2.5, output: 15 }
  },
  'gemini-2.5-flash': {
    input: 0.3,
    cachedInput: 0.03,
    cacheWrite: 0.3,
    output: 2.5
  },
  'gemini-2.5-flash-lite': {
    input: 0.1,
    cachedInput: 0.01,
    cacheWrite: 0.1,
    output: 0.4
  },
  'gemini-3-pro': {
    input: 2,
    cachedInput: 0.2,
    cacheWrite: 2,
    output: 12,
    longContext: { input: 4, cachedInput: 0.4, cacheWrite: 4, output: 18 }
  },
  'gemini-3.1-pro': {
    input: 2,
    cachedInput: 0.2,
    cacheWrite: 2,
    output: 12,
    longContext: { input: 4, cachedInput: 0.4, cacheWrite: 4, output: 18 }
  },
  'gemini-3-flash': {
    input: 0.5,
    cachedInput: 0.05,
    cacheWrite: 0.5,
    output: 3
  },
  'gemini-3.1-flash-lite': {
    input: 0.25,
    cachedInput: 0.025,
    cacheWrite: 0.25,
    output: 1.5
  },
  'claude-sonnet-4': {
    input: 3,
    cachedInput: 0.3,
    cacheWrite: 3.75,
    output: 15
  },
  'claude-sonnet-4-5': {
    input: 3,
    cachedInput: 0.3,
    cacheWrite: 3.75,
    output: 15
  },
  'claude-sonnet-4-6': {
    input: 3,
    cachedInput: 0.3,
    cacheWrite: 3.75,
    output: 15
  },
  'claude-opus-4': {
    input: 15,
    cachedInput: 1.5,
    cacheWrite: 18.75,
    output: 75
  },
  'claude-opus-4-5': {
    input: 5,
    cachedInput: 0.5,
    cacheWrite: 6.25,
    output: 25
  },
  'claude-opus-4-6': {
    input: 5,
    cachedInput: 0.5,
    cacheWrite: 6.25,
    output: 25
  },
  'claude-opus-5-5': {
    input: 4,
    cachedInput: 0.2,
    cacheWrite: 5,
    output: 20
  },
  'claude-haiku-4-5': {
    input: 1,
    cachedInput: 0.1,
    cacheWrite: 1.25,
    output: 5
  }
}

/** Offline fallback for historic numeric Antigravity model enum IDs when metadata omits names. */
export const ANTIGRAVITY_FALLBACK_MODEL_IDS: Readonly<Record<number, string>> = {
  246: 'gemini-2.5-pro',
  281: 'claude-sonnet-4',
  282: 'claude-sonnet-4',
  290: 'claude-opus-4',
  291: 'claude-opus-4',
  312: 'gemini-2.5-flash',
  313: 'gemini-2.5-flash-thinking',
  329: 'gemini-2.5-flash-thinking',
  330: 'gemini-2.5-flash-lite',
  333: 'claude-sonnet-4-5',
  334: 'claude-sonnet-4-5',
  340: 'claude-haiku-4-5',
  341: 'claude-haiku-4-5',
  342: 'gpt-oss-120b-medium',
  1016: 'gemini-3.1-pro',
  1018: 'gemini-3-flash-preview',
  1020: 'gemini-3.5-flash-medium',
  1021: 'gemini-3.1-flash-image',
  1026: 'claude-opus-4-6',
  1035: 'claude-sonnet-4-6',
  1036: 'gemini-3.1-pro',
  1037: 'gemini-3.1-pro',
  1047: 'gemini-3-flash-preview',
  1050: 'gemini-3.1-flash-lite',
  1071: 'gemini-3.6-flash-high',
  1072: 'gemini-3.6-flash-medium',
  1073: 'gemini-3.6-flash-low',
  1084: 'gemini-3-flash-preview',
  1132: 'gemini-3.5-flash-high',
  1133: 'gemini-3.5-flash-high',
  1187: 'gemini-3.5-flash-extra-low',
  1196: 'gemini-3.6-flash',
  1266: 'gemini-3.6-flash',
  1298: 'gemini-3.7-flash-high',
  1299: 'gemini-3.7-flash-medium',
  1300: 'gemini-3.7-flash-low',
  1301: 'gemini-3.7-flash-tiered',
  1318: 'gemini-3.8-flash-high',
  1319: 'gemini-3.8-flash-medium',
  1320: 'gemini-3.8-flash-low',
  1322: 'gemini-3.8-flash-tiered',
  1402: 'claude-opus-5-5',
  1417: 'gemini-4-argon',
  1418: 'gemini-4-argon',
  1419: 'gemini-4-argon',
  1427: 'gemini-4-carbon',
  1437: 'gemini-4-carbon',
  1525: 'gemini-4-hydrogen',
  1526: 'gemini-4-hydrogen',
  1527: 'gemini-4-hydrogen',
  1532: 'gemini-4-neon',
  1533: 'gemini-4-neon',
  1535: 'gemini-4-neon',
  1537: 'gemini-pro-orchestrator-neon',
  1667: 'gemini-pro-orchestrator',
  1669: 'gemini-4-hydrogen-orchestrator'
}

// Recognized effort, preview, and release-date suffixes (never strips model minor versions).
const MODEL_VARIANT_SUFFIX_RE =
  /-(?:extra-low|minimal|low|medium|high|xhigh|max|tiered|control|thinking|agent|orchestrator|preview|exp|latest|20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|00\d)$/

export function normalizeAntigravityModelName(raw: string | null | undefined): string {
  if (!raw) {
    return ''
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  const normalized = trimmed
    .toLowerCase()
    .replace(/\s*\(([^)]*)\)\s*$/, '-$1')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
  if (normalized.startsWith('claude-')) {
    return normalized
      .replace(/^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku)/, 'claude-$2-$1')
      .replaceAll('.', '-')
  }
  return normalized
}

export function isConcreteAntigravityModel(model: string): boolean {
  return (
    /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/.test(model) &&
    !/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model)
  )
}

export function normalizeAntigravityModelForPricing(model: string | null): string | null {
  if (!model) {
    return null
  }
  let current = normalizeAntigravityModelName(model)
  if (!current) {
    return null
  }
  for (let i = 0; i < 6; i++) {
    if (Object.hasOwn(ANTIGRAVITY_MODEL_PRICING, current)) {
      return current
    }
    const stripped = current.replace(MODEL_VARIANT_SUFFIX_RE, '')
    if (stripped === current) {
      break
    }
    current = stripped
  }
  return Object.hasOwn(ANTIGRAVITY_MODEL_PRICING, current) ? current : null
}

export type AntigravityBillableTokens = {
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  longContextInputTokens: number
  longContextCachedInputTokens: number
  longContextCacheWriteInputTokens: number
  longContextOutputTokens: number
}

function priceAntigravityTokens(
  rates: AntigravityTokenRates,
  inputTokens: number,
  cachedInputTokens: number,
  cacheWriteInputTokens: number,
  outputTokens: number
): number {
  const totalInput = Math.max(inputTokens, 0)
  const clampedCached = Math.min(Math.max(cachedInputTokens, 0), totalInput)
  const clampedCacheWrite = Math.min(Math.max(cacheWriteInputTokens, 0), clampedCached)
  const cacheReadTokens = Math.max(clampedCached - clampedCacheWrite, 0)
  const uncachedInputTokens = Math.max(totalInput - clampedCached, 0)
  return (
    uncachedInputTokens * rates.input +
    cacheReadTokens * rates.cachedInput +
    clampedCacheWrite * rates.cacheWrite +
    Math.max(outputTokens, 0) * rates.output
  )
}

export function estimateAntigravityCostUsd(
  model: string | null,
  tokens: AntigravityBillableTokens
): number | null {
  const normalized = normalizeAntigravityModelForPricing(model)
  if (!normalized) {
    return null
  }
  const pricing = ANTIGRAVITY_MODEL_PRICING[normalized]
  if (!pricing.longContext) {
    return (
      priceAntigravityTokens(
        pricing,
        tokens.inputTokens,
        tokens.cachedInputTokens,
        tokens.cacheWriteInputTokens,
        tokens.outputTokens
      ) / 1_000_000
    )
  }
  const longInput = Math.min(
    Math.max(tokens.longContextInputTokens, 0),
    Math.max(tokens.inputTokens, 0)
  )
  const longCached = Math.min(
    Math.max(tokens.longContextCachedInputTokens, 0),
    Math.max(tokens.cachedInputTokens, 0)
  )
  const longCacheWrite = Math.min(Math.max(tokens.longContextCacheWriteInputTokens, 0), longCached)
  const longOutput = Math.min(
    Math.max(tokens.longContextOutputTokens, 0),
    Math.max(tokens.outputTokens, 0)
  )
  return (
    (priceAntigravityTokens(
      pricing,
      tokens.inputTokens - longInput,
      tokens.cachedInputTokens - longCached,
      tokens.cacheWriteInputTokens - longCacheWrite,
      tokens.outputTokens - longOutput
    ) +
      priceAntigravityTokens(
        pricing.longContext,
        longInput,
        longCached,
        longCacheWrite,
        longOutput
      )) /
    1_000_000
  )
}

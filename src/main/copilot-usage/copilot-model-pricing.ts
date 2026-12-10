// Why: Copilot routes the same OpenAI and Anthropic models as Codex/Claude; reuse their list-price tables.
import {
  LONG_CONTEXT_THRESHOLD_TOKENS,
  MODEL_PRICING as CODEX_MODEL_PRICING,
  normalizeModelForPricing as normalizeCodexModel,
  type CodexModelPricing
} from '../codex-usage/codex-model-pricing'
import {
  MODEL_PRICING as CLAUDE_MODEL_PRICING,
  normalizeModelForPricing as normalizeClaudeModel
} from '../claude-usage/claude-model-pricing'

export type CopilotTokenRates = {
  input: number
  cachedInput: number
  output: number
  cacheWrite: number
  /** Present when the model bills a higher tier above `longContextThresholdTokens`. */
  longContext?: Omit<CopilotTokenRates, 'longContext' | 'longContextThresholdTokens'>
  /** Prompt-size gate for `longContext` rates; null/undefined means base rates only. */
  longContextThresholdTokens?: number
}

const GEMINI_PROMPT_LONG_CONTEXT_THRESHOLD_TOKENS = 200_000

const GEMINI_31_PRO_LONG_CONTEXT_RATES: Omit<
  CopilotTokenRates,
  'longContext' | 'longContextThresholdTokens'
> = { input: 4, cachedInput: 0.4, output: 18, cacheWrite: 4 }

const UNPRICED_LABELS = new Set(['auto', 'default', 'unknown'])

const DATED_SNAPSHOT_SUFFIX = /^\d{4}-\d{2}-\d{2}$/

// Why: Codex prices these sibling names at the parent key; the sibling-prefix guard would otherwise drop them.
const CODEX_PRICING_ALIASES: Record<string, string> = { 'gpt-5-codex': 'gpt-5' }

// Why: OpenAI API list prices (USD per 1M tokens), platform.openai.com/docs/pricing — checked 2026-12-06.
const COPILOT_OPENAI_PRICING: Record<string, CopilotTokenRates> = {
  'gpt-4.1': { input: 2, cachedInput: 0.5, output: 8, cacheWrite: 2 },
  'gpt-4.1-mini': { input: 0.4, cachedInput: 0.1, output: 1.6, cacheWrite: 0.4 },
  'gpt-4.1-nano': { input: 0.1, cachedInput: 0.025, output: 0.4, cacheWrite: 0.1 },
  'gpt-4o': { input: 2.5, cachedInput: 1.25, output: 10, cacheWrite: 2.5 },
  'gpt-4o-mini': { input: 0.15, cachedInput: 0.075, output: 0.6, cacheWrite: 0.15 },
  'gpt-5-mini': { input: 0.25, cachedInput: 0.025, output: 2, cacheWrite: 0.25 },
  'gpt-5.1-codex-mini': { input: 0.25, cachedInput: 0.025, output: 2, cacheWrite: 0.25 },
  o3: { input: 2, cachedInput: 0.5, output: 8, cacheWrite: 2 },
  'o3-mini': { input: 1.1, cachedInput: 0.55, output: 4.4, cacheWrite: 1.1 },
  'o3-pro': { input: 20, cachedInput: 20, output: 80, cacheWrite: 20 },
  'o4-mini': { input: 1.1, cachedInput: 0.275, output: 4.4, cacheWrite: 1.1 }
}

// Why: Google AI Gemini API list prices (USD per 1M tokens), ai.google.dev/gemini-api/docs/pricing — checked 2026-12-06.
const GEMINI_MODEL_PRICING: Record<string, CopilotTokenRates> = {
  'gemini-2.5-pro': {
    input: 1.25,
    cachedInput: 0.31,
    output: 10,
    cacheWrite: 1.25,
    longContextThresholdTokens: GEMINI_PROMPT_LONG_CONTEXT_THRESHOLD_TOKENS,
    longContext: { input: 2.5, cachedInput: 0.25, output: 15, cacheWrite: 2.5 }
  },
  'gemini-2.5-flash': { input: 0.3, cachedInput: 0.075, output: 2.5, cacheWrite: 0.3 },
  'gemini-2.5-flash-lite': { input: 0.1, cachedInput: 0.01, output: 0.4, cacheWrite: 0.1 },
  'gemini-2.0-flash': { input: 0.1, cachedInput: 0.025, output: 0.4, cacheWrite: 0.1 },
  'gemini-2.0-flash-lite': { input: 0.075, cachedInput: 0.01875, output: 0.3, cacheWrite: 0.075 },
  'gemini-1.5-pro': { input: 1.25, cachedInput: 0.3125, output: 5, cacheWrite: 1.25 },
  'gemini-1.5-flash': { input: 0.075, cachedInput: 0.01875, output: 0.3, cacheWrite: 0.075 },
  'gemini-3-pro-preview': {
    input: 2,
    cachedInput: 0.2,
    output: 12,
    cacheWrite: 2,
    longContextThresholdTokens: GEMINI_PROMPT_LONG_CONTEXT_THRESHOLD_TOKENS,
    longContext: GEMINI_31_PRO_LONG_CONTEXT_RATES
  },
  'gemini-3.1-pro': {
    input: 2,
    cachedInput: 0.2,
    output: 12,
    cacheWrite: 2,
    longContextThresholdTokens: GEMINI_PROMPT_LONG_CONTEXT_THRESHOLD_TOKENS,
    longContext: GEMINI_31_PRO_LONG_CONTEXT_RATES
  }
}

// Why: xAI public API list prices (USD per 1M tokens), docs.x.ai/docs/models — checked 2026-12-06.
const GROK_MODEL_PRICING: Record<string, CopilotTokenRates> = {
  'grok-4': { input: 3, cachedInput: 0.75, output: 15, cacheWrite: 3 },
  'grok-3': { input: 3, cachedInput: 0.75, output: 15, cacheWrite: 3 },
  'grok-3-fast': { input: 5, cachedInput: 1.25, output: 25, cacheWrite: 5 },
  'grok-3-mini': { input: 0.3, cachedInput: 0.075, output: 0.5, cacheWrite: 0.3 },
  'grok-4-1-fast-reasoning': { input: 0.2, cachedInput: 0.05, output: 0.5, cacheWrite: 0.2 },
  'grok-code-fast-1': { input: 0.2, cachedInput: 0.02, output: 1.5, cacheWrite: 0.2 }
}

const TIER_SUFFIXES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'none', 'build']

function stripTierSuffixes(model: string): string {
  let current = model
  for (let index = 0; index < 4; index++) {
    const suffix = TIER_SUFFIXES.find((tier) => current.endsWith(`-${tier}`))
    if (!suffix) {
      return current
    }
    current = current.slice(0, -suffix.length - 1)
  }
  return current
}

function isExactOrDatedSnapshot(model: string, base: string): boolean {
  if (model === base) {
    return true
  }
  if (!model.startsWith(`${base}-`)) {
    return false
  }
  return DATED_SNAPSHOT_SUFFIX.test(model.slice(base.length + 1))
}

function fromCodexPricing(pricing: CodexModelPricing): CopilotTokenRates {
  return {
    input: pricing.input,
    cachedInput: pricing.cachedInput,
    output: pricing.output,
    cacheWrite: pricing.input,
    // Codex long-context applies to the whole request once prompt tokens clear the shared gate.
    ...(pricing.longContext
      ? {
          longContext: {
            input: pricing.longContext.input,
            cachedInput: pricing.longContext.cachedInput,
            output: pricing.longContext.output,
            cacheWrite: pricing.longContext.input
          },
          longContextThresholdTokens: LONG_CONTEXT_THRESHOLD_TOKENS
        }
      : {})
  }
}

function fromClaudePricing(pricing: (typeof CLAUDE_MODEL_PRICING)[string]): CopilotTokenRates {
  return {
    input: pricing.input,
    cachedInput: pricing.cacheRead,
    output: pricing.output,
    cacheWrite: pricing.cacheWrite,
    ...(pricing.longContext
      ? {
          longContext: {
            input: pricing.longContext.input,
            cachedInput: pricing.longContext.cacheRead,
            output: pricing.longContext.output,
            cacheWrite: pricing.longContext.cacheWrite
          },
          longContextThresholdTokens: pricing.longContext.thresholdTokens
        }
      : {})
  }
}

function normalizeCopilotOpenAiModel(model: string): string | null {
  const normalized = stripTierSuffixes(model.toLowerCase().trim())
  if (Object.hasOwn(COPILOT_OPENAI_PRICING, normalized)) {
    return normalized
  }
  if (isExactOrDatedSnapshot(normalized, 'gpt-4.1')) {
    return 'gpt-4.1'
  }
  if (isExactOrDatedSnapshot(normalized, 'gpt-4o')) {
    return 'gpt-4o'
  }
  if (isExactOrDatedSnapshot(normalized, 'gpt-5-mini')) {
    return 'gpt-5-mini'
  }
  if (isExactOrDatedSnapshot(normalized, 'gpt-5.1-codex-mini')) {
    return 'gpt-5.1-codex-mini'
  }
  if (isExactOrDatedSnapshot(normalized, 'o3')) {
    return 'o3'
  }
  if (isExactOrDatedSnapshot(normalized, 'o4-mini')) {
    return 'o4-mini'
  }
  return null
}

function normalizeGeminiModel(model: string): string | null {
  const normalized = stripTierSuffixes(model.toLowerCase().trim())
  if (Object.hasOwn(GEMINI_MODEL_PRICING, normalized)) {
    return normalized
  }
  if (isExactOrDatedSnapshot(normalized, 'gemini-3-pro-preview')) {
    return 'gemini-3-pro-preview'
  }
  if (isExactOrDatedSnapshot(normalized, 'gemini-3.1-pro')) {
    return 'gemini-3.1-pro'
  }
  if (isExactOrDatedSnapshot(normalized, 'gemini-2.5-pro')) {
    return 'gemini-2.5-pro'
  }
  if (isExactOrDatedSnapshot(normalized, 'gemini-2.5-flash')) {
    return 'gemini-2.5-flash'
  }
  if (isExactOrDatedSnapshot(normalized, 'gemini-2.0-flash')) {
    return 'gemini-2.0-flash'
  }
  if (isExactOrDatedSnapshot(normalized, 'gemini-1.5-pro')) {
    return 'gemini-1.5-pro'
  }
  if (isExactOrDatedSnapshot(normalized, 'gemini-1.5-flash')) {
    return 'gemini-1.5-flash'
  }
  return null
}

function normalizeGrokModel(model: string): string | null {
  const normalized = stripTierSuffixes(model.toLowerCase().trim())
  if (
    normalized === 'grok-4-1-fast-reasoning' ||
    normalized.startsWith('grok-4-1-fast-reasoning-') ||
    normalized === 'grok-4-1-fast' ||
    normalized.startsWith('grok-4-1-fast-')
  ) {
    return 'grok-4-1-fast-reasoning'
  }
  if (isExactOrDatedSnapshot(normalized, 'grok-code-fast-1')) {
    return 'grok-code-fast-1'
  }
  if (normalized === 'grok-4-fast' || normalized.startsWith('grok-4-fast-')) {
    return 'grok-4-1-fast-reasoning'
  }
  if (Object.hasOwn(GROK_MODEL_PRICING, normalized)) {
    return normalized
  }
  if (isExactOrDatedSnapshot(normalized, 'grok-3-mini')) {
    return 'grok-3-mini'
  }
  if (isExactOrDatedSnapshot(normalized, 'grok-3-fast')) {
    return 'grok-3-fast'
  }
  if (isExactOrDatedSnapshot(normalized, 'grok-3')) {
    return 'grok-3'
  }
  if (normalized === 'grok-4' || normalized === 'grok-4-0709') {
    return 'grok-4'
  }
  return null
}

function isUnpricedCodexMini(model: string): boolean {
  const normalized = stripTierSuffixes(model.toLowerCase().trim())
  return /-codex-mini(?:-|$)/.test(normalized) && normalizeCopilotOpenAiModel(model) === null
}

function resolveCodexPricingKey(model: string): string | null {
  const codexKey = normalizeCodexModel(model)
  if (!codexKey) {
    return null
  }
  const normalized = stripTierSuffixes(model.toLowerCase().trim())
  if (normalized === codexKey || Object.hasOwn(CODEX_MODEL_PRICING, normalized)) {
    return Object.hasOwn(CODEX_MODEL_PRICING, normalized) ? normalized : codexKey
  }
  const alias = Object.keys(CODEX_PRICING_ALIASES).find((key) =>
    isExactOrDatedSnapshot(normalized, key)
  )
  if (alias && CODEX_PRICING_ALIASES[alias] === codexKey) {
    return codexKey
  }
  const datedKeys = Object.keys(CODEX_MODEL_PRICING)
    .sort((left, right) => right.length - left.length)
    .filter((key) => isExactOrDatedSnapshot(normalized, key))
  if (datedKeys.length > 0) {
    return datedKeys[0]
  }
  if (normalizeCodexModel(normalized) === codexKey && !normalized.startsWith(`${codexKey}-`)) {
    return codexKey
  }
  return null
}

export function normalizeModelForPricing(model: string | null): string | null {
  if (!model?.trim()) {
    return null
  }
  const lower = model.toLowerCase().trim()
  if (UNPRICED_LABELS.has(lower)) {
    return null
  }
  const copilotOpenAi = normalizeCopilotOpenAiModel(lower)
  if (copilotOpenAi) {
    return copilotOpenAi
  }
  if (isUnpricedCodexMini(model)) {
    return null
  }
  return (
    resolveCodexPricingKey(model) ??
    normalizeClaudeModel(model) ??
    normalizeGeminiModel(lower) ??
    normalizeGrokModel(lower)
  )
}

export function resolveCopilotTokenRates(model: string | null): CopilotTokenRates | null {
  const key = normalizeModelForPricing(model)
  if (!key) {
    return null
  }
  if (Object.hasOwn(COPILOT_OPENAI_PRICING, key)) {
    return COPILOT_OPENAI_PRICING[key]
  }
  if (Object.hasOwn(CODEX_MODEL_PRICING, key)) {
    return fromCodexPricing(CODEX_MODEL_PRICING[key])
  }
  if (Object.hasOwn(CLAUDE_MODEL_PRICING, key)) {
    return fromClaudePricing(CLAUDE_MODEL_PRICING[key])
  }
  if (Object.hasOwn(GEMINI_MODEL_PRICING, key)) {
    return GEMINI_MODEL_PRICING[key]
  }
  if (Object.hasOwn(GROK_MODEL_PRICING, key)) {
    return GROK_MODEL_PRICING[key]
  }
  return null
}

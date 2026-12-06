/**
 * International (Singapore) DashScope / QwenCloud list prices in USD per 1M tokens.
 * Primary SoT: https://docs.qwencloud.com/developer-guides/getting-started/model-prices
 * Secondary (coder-plus tiers + cache notes):
 * https://www.alibabacloud.com/help/en/model-studio/qwen3-coder-plus-price-drop
 * https://www.alibabacloud.com/help/en/model-studio/qwen-coder
 *
 * Why rollup uses the ≤32K / ≤256K International base tier for tiered models: daily
 * aggregates do not retain per-request input size, so event-level tier selection would
 * require scanner-time cost persistence. The base tier is the common Qwen Code agent
 * request size and understates cost for long-context requests rather than inventing a
 * blended rate. UI `apiCostNote` surfaces this approximation to users.
 *
 * Cache: coder models use published implicit-cache rates (typically 20% of input).
 * Max / Plus / Flash rows often omit a public cache column (“Context cache enjoys a
 * discount”); those keep cachedInput === input and the UI notes possible overstatement.
 */

export type QwenTokenRates = {
  input: number
  /** Cache-hit / implicit-cache input rate when published; otherwise equals `input`. */
  cachedInput: number
  output: number
  /** Thinking-mode output (CoT + response) when the public table splits non-thinking vs thinking. */
  thinkingOutput?: number
}

export type QwenModelPricing = QwenTokenRates

/** Rates are USD per 1M tokens (International / Singapore). */
export const MODEL_PRICING: Record<string, QwenModelPricing> = {
  // Qwen Coder — International ≤32K base tier.
  // Implicit cache hit = 20% of input (Qwen-Coder docs); main QwenCloud table omits cache.
  'qwen3-coder-flash': { input: 0.3, cachedInput: 0.06, output: 1.5 },
  // Why keep plus priced: Alibaba Model Studio docs list International ≤32K at $1 in / $5 out
  // (see qwen3-coder-plus-price-drop + qwen-coder pages). Condensed QwenCloud model-prices
  // currently emphasizes flash only; rates re-verified 2026-12-06 against that second URL.
  // Implicit cache = 20% of input ($0.2) per Qwen-Coder context-cache notes.
  'qwen3-coder-plus': { input: 1, cachedInput: 0.2, output: 5 },

  // Qwen Max family — flat International rates; main table has no cache column so cached = input.
  'qwen4-max': { input: 1.5, cachedInput: 1.5, output: 4.5 },
  'qwen3.8-max': { input: 2, cachedInput: 2, output: 6 },
  'qwen3.7-max': { input: 2.5, cachedInput: 2.5, output: 7.5 },
  'qwen-max': { input: 1.6, cachedInput: 1.6, output: 6.4 },

  // Qwen Plus — International ≤256K base tier; thinkingOutput is the thinking-mode column.
  // Cache column absent on International table → cached tokens billed as regular input.
  'qwen3.7-plus': { input: 0.4, cachedInput: 0.4, output: 1.6, thinkingOutput: 1.6 },
  'qwen3.6-plus': { input: 0.5, cachedInput: 0.5, output: 3, thinkingOutput: 3 },
  'qwen3.5-plus': { input: 0.4, cachedInput: 0.4, output: 2.4, thinkingOutput: 2.4 },
  'qwen-plus': { input: 0.4, cachedInput: 0.4, output: 1.2, thinkingOutput: 4 },

  // Qwen Flash — International base tiers (≤32K / ≤256K / flat as published).
  'qwen3.8-flash': { input: 0.15, cachedInput: 0.15, output: 0.47 },
  'qwen3.7-flash': { input: 0.03, cachedInput: 0.03, output: 0.13 },
  'qwen3.6-flash': { input: 0.25, cachedInput: 0.25, output: 1.5 },
  'qwen3.5-flash': { input: 0.1, cachedInput: 0.1, output: 0.4 },
  'qwen-flash': { input: 0.05, cachedInput: 0.05, output: 0.4 }
}

/** Strip dated snapshot suffixes like `-2025-07-28` or compact `-0902`. */
function stripDatedSnapshotSuffix(model: string): string {
  // Full ISO-ish dates used by Qwen snapshots.
  const withDashes = model.replace(/-\d{4}-\d{2}-\d{2}$/, '')
  if (withDashes !== model) {
    return withDashes
  }
  // Compact MMDD snapshots (e.g. qwen3.8-max-0902).
  return model.replace(/-\d{4}$/, '')
}

/** Map hyphenated aliases (qwen3-5-plus) onto dotted public ids (qwen3.5-plus). */
function normalizeDottedFamily(model: string): string {
  return model.replace(/^qwen3-(\d)-/, 'qwen3.$1-').replace(/^qwen3-(\d)(\d)-/, 'qwen3.$1.$2-')
}

/**
 * Collapse log / alias model ids onto a `MODEL_PRICING` key.
 * Unknown and empty models return null so rollups can flag `hasUnpricedModels`.
 */
export function normalizeModelForPricing(model: string | null): string | null {
  if (!model) {
    return null
  }

  const lower = normalizeDottedFamily(stripDatedSnapshotSuffix(model.toLowerCase().trim()))
  if (!lower) {
    return null
  }

  // Exact table keys first.
  if (Object.hasOwn(MODEL_PRICING, lower)) {
    return lower
  }

  // Latest / preview aliases share the family's current list price.
  if (lower === 'qwen-plus-latest' || lower.startsWith('qwen-plus-')) {
    return 'qwen-plus'
  }
  if (lower === 'qwen3.7-plus' || lower.startsWith('qwen3.7-plus-')) {
    return 'qwen3.7-plus'
  }
  if (lower === 'qwen3.6-plus' || lower.startsWith('qwen3.6-plus-')) {
    return 'qwen3.6-plus'
  }
  if (lower === 'qwen3.5-plus' || lower.startsWith('qwen3.5-plus-')) {
    return 'qwen3.5-plus'
  }
  // Why leave `qwen3-plus` unpriced: bare family alias is ambiguous (3.5 / 3.6 / 3.7 plus
  // rates differ). Prefer exact log ids (`qwen3.5-plus`, hyphen `qwen3-5-plus`, dated
  // snapshots) over guessing a generation; unknown → hasUnpricedModels.

  if (lower === 'qwen3-coder-flash' || lower.startsWith('qwen3-coder-flash-')) {
    return 'qwen3-coder-flash'
  }
  if (lower === 'qwen3-coder-plus' || lower.startsWith('qwen3-coder-plus-')) {
    return 'qwen3-coder-plus'
  }
  // Why: bare `qwen3-coder` is common in local logs but is not a DashScope list id; map to
  // plus (the full hosted coder SKU) rather than flash so API-equivalent cost is not understated.
  if (lower === 'qwen3-coder') {
    return 'qwen3-coder-plus'
  }

  if (lower === 'qwen3.8-flash' || lower.startsWith('qwen3.8-flash-')) {
    return 'qwen3.8-flash'
  }
  if (lower === 'qwen3.7-flash' || lower.startsWith('qwen3.7-flash-')) {
    return 'qwen3.7-flash'
  }
  if (lower === 'qwen3.6-flash' || lower.startsWith('qwen3.6-flash-')) {
    return 'qwen3.6-flash'
  }
  if (lower === 'qwen3.5-flash' || lower.startsWith('qwen3.5-flash-')) {
    return 'qwen3.5-flash'
  }
  if (lower === 'qwen-flash' || lower.startsWith('qwen-flash-')) {
    return 'qwen-flash'
  }

  if (lower === 'qwen4-max' || lower.startsWith('qwen4-max-')) {
    return 'qwen4-max'
  }
  if (lower === 'qwen3.8-max' || lower.startsWith('qwen3.8-max-')) {
    return 'qwen3.8-max'
  }
  if (lower === 'qwen3.7-max' || lower.startsWith('qwen3.7-max-')) {
    return 'qwen3.7-max'
  }
  // Why: logs may emit the family name without the minor version; pin to the current Int'l max.
  if (lower === 'qwen3-max' || lower.startsWith('qwen3-max-')) {
    return 'qwen3.7-max'
  }
  if (lower === 'qwen-max' || lower.startsWith('qwen-max-')) {
    return 'qwen-max'
  }

  // `qwen-turbo` / `qwen3-turbo` are absent from the current International table → unpriced.
  return null
}

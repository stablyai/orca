import {
  hasPromptCacheHeadline,
  promptCacheHitRate,
  promptCacheTokensSaved,
  PROMPT_CACHE_HEADLINE_MIN_PROMPT_TOKENS,
  type PromptCacheBucket,
  type PromptCacheSummary
} from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import { formatAutomationTokens, formatSharePercent } from './usage-formatters'

export function formatPromptCacheRate(bucket: PromptCacheBucket, intlLocale?: string): string {
  const rate = promptCacheHitRate(bucket)
  return rate === null ? '—' : formatSharePercent(rate, intlLocale)
}

/** Tokens saved, or a dash when no headline run was measured (unknown is not zero). */
export function formatPromptCacheSaved(summary: PromptCacheSummary, intlLocale?: string): string {
  return hasPromptCacheHeadline(summary)
    ? formatAutomationTokens(promptCacheTokensSaved(summary), intlLocale)
    : '—'
}

export function formatPromptCacheFloor(intlLocale?: string): string {
  return formatAutomationTokens(PROMPT_CACHE_HEADLINE_MIN_PROMPT_TOKENS, intlLocale)
}

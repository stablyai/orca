import {
  mergePromptCacheSummaries,
  type PromptCacheSummary
} from '../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import {
  PROMPT_CACHE_SOURCES,
  type PromptCacheBreakdown,
  type PromptCacheSource
} from '../../../../shared/agent-usage/prompt-cache/prompt-cache-breakdown'

/** Providers Orca reads cache numbers for, always listed so a missing one reads as no runs. */
const LISTED_PROVIDERS = ['claude', 'codex', 'grok', 'antigravity']

export type PromptCacheProviderView = {
  agent: string
  total: PromptCacheSummary
  sources: { source: PromptCacheSource; summary: PromptCacheSummary }[]
}

/** One entry per provider, listed ones first, each with its sources in a fixed order. */
export function promptCacheProviderViews(
  rows: PromptCacheBreakdown['rows']
): PromptCacheProviderView[] {
  const others = [...new Set(rows.map((row) => row.agent))]
    .filter((agent) => !LISTED_PROVIDERS.includes(agent))
    .sort()
  return [...LISTED_PROVIDERS, ...others].map((agent) => {
    const sources = PROMPT_CACHE_SOURCES.flatMap((source) => {
      const own = rows.filter((row) => row.agent === agent && row.source === source)
      return own.length > 0
        ? [{ source, summary: mergePromptCacheSummaries(own.map((row) => row.summary)) }]
        : []
    })
    return {
      agent,
      total: mergePromptCacheSummaries(sources.map((entry) => entry.summary)),
      sources
    }
  })
}

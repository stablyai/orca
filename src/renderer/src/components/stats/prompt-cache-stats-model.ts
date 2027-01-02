import {
  mergePromptCacheSummaries,
  type PromptCacheSummary
} from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import {
  PROMPT_CACHE_SOURCES,
  type PromptCacheBreakdown,
  type PromptCacheSource
} from '#shared/agent-usage/prompt-cache/prompt-cache-breakdown'

/** Providers Orca reads cache numbers for, always listed so a missing one reads as no runs. */
export const LISTED_PROVIDERS = ['claude', 'codex', 'grok', 'antigravity']

/** A person's read may wake the shown host though another one is focused; rechecks and remounts never do. */
export function promptCacheReadIntent(
  requested: boolean,
  rechecks: number
): { wake: true } | { background: true } {
  return requested && rechecks === 0 ? { wake: true } : { background: true }
}

export type PromptCacheProviderView = {
  agent: string
  total: PromptCacheSummary
  sources: { source: PromptCacheSource; summary: PromptCacheSummary }[]
}

/** One entry per measurable provider, each with its sources in a fixed order; other agents get none. */
export function promptCacheProviderViews(
  rows: PromptCacheBreakdown['rows']
): PromptCacheProviderView[] {
  return LISTED_PROVIDERS.map((agent) => {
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

/** Runs from agents Orca reads no usage for; they get no provider row. */
export function promptCacheUnmeasuredRuns(rows: PromptCacheBreakdown['rows']): number {
  return rows
    .filter((row) => !LISTED_PROVIDERS.includes(row.agent))
    .reduce(
      (sum, { summary: s }) => sum + s.first.runs + s.resumed.runs + s.short.runs + s.unknownRuns,
      0
    )
}

/** The overview's totals: measured providers, plus every run from other agents as unknown. */
export function promptCacheOverviewTotal(rows: PromptCacheBreakdown['rows']): PromptCacheSummary {
  const total = mergePromptCacheSummaries(promptCacheProviderViews(rows).map((view) => view.total))
  return { ...total, unknownRuns: total.unknownRuns + promptCacheUnmeasuredRuns(rows) }
}

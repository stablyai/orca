import React from 'react'
import { Button } from '../ui/button'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  hasPromptCacheHeadline,
  hasPromptCacheRuns,
  promptCacheHitRate,
  type PromptCacheSummary
} from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import type { PromptCacheBreakdown } from '#shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import {
  formatPromptCacheFloor,
  formatPromptCacheRate,
  formatPromptCacheSaved
} from './prompt-cache-format'
import { promptCacheOverviewTotal, promptCacheProviderViews } from './prompt-cache-stats-model'
import { providerLabel, usePromptCacheBreakdown } from './PromptCacheStatsSection'
import { formatSharePercent } from './usage-formatters'

/** First and resumed runs together: the provider's headline hit rate; null when none was measured. */
function headlineRate(summary: PromptCacheSummary): number | null {
  const { first, resumed } = summary
  return promptCacheHitRate({
    runs: first.runs + resumed.runs,
    promptTokens: first.promptTokens + resumed.promptTokens,
    cacheReadTokens: first.cacheReadTokens + resumed.cacheReadTokens,
    cacheWriteTokens: first.cacheWriteTokens + resumed.cacheWriteTokens
  })
}

/** Why a provider has no bar: words, never 0%. No runs yet proves nothing while usage is recording. */
function noRateText(summary: PromptCacheSummary, pending: boolean, t: Translate): string {
  if (!hasPromptCacheRuns(summary)) {
    if (pending) {
      return '—'
    }
    return t('auto.components.stats.PromptCacheOverviewCard.noRuns', 'No runs')
  }
  return summary.short.runs > 0 && summary.unknownRuns === 0
    ? t('auto.components.stats.PromptCacheOverviewCard.shortOnly', 'Short runs only')
    : t('auto.components.stats.PromptCacheOverviewCard.unknown', 'Unknown')
}

function Figure({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="min-w-0">
      <p className="text-lg font-semibold leading-tight tabular-nums text-foreground">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  )
}

/** The overview's prompt cache summary: headline figures and one hit rate bar per provider. */
export function PromptCacheOverviewSummary({
  breakdown,
  onViewBreakdown
}: {
  breakdown: PromptCacheBreakdown
  onViewBreakdown: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const providers = promptCacheProviderViews(breakdown.rows)
  const total = promptCacheOverviewTotal(breakdown.rows)
  return (
    <section className="rounded-lg border border-border/60 bg-card/40 p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-foreground">
            {t('auto.components.stats.PromptCacheOverviewCard.title', 'Prompt cache')}
          </h4>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.stats.PromptCacheOverviewCard.window',
              "Each automation's kept runs, a bot's automations included, and the last 30 days of workers and bot chats; runs under {{floor}} prompt tokens left out.",
              { floor: formatPromptCacheFloor(intlLocale) }
            )}
          </p>
        </div>
        <Button variant="link" size="inlineText" className="shrink-0" onClick={onViewBreakdown}>
          {t('auto.components.stats.PromptCacheOverviewCard.viewBreakdown', 'View breakdown')}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 @md:grid-cols-4">
        <Figure
          label={t('auto.components.stats.PromptCacheOverviewCard.firstRate', 'First-run hit rate')}
          value={formatPromptCacheRate(total.first, intlLocale)}
        />
        <Figure
          label={t('auto.components.stats.PromptCacheOverviewCard.resumedRate', 'Resumed hit rate')}
          value={formatPromptCacheRate(total.resumed, intlLocale)}
        />
        <Figure
          label={t('auto.components.stats.PromptCacheOverviewCard.saved', 'Tokens saved')}
          value={formatPromptCacheSaved(total, intlLocale)}
        />
        <Figure
          label={t('auto.components.stats.PromptCacheOverviewCard.unknownRuns', 'Unknown runs')}
          value={total.unknownRuns.toLocaleString(intlLocale)}
        />
      </div>
      <div className="mt-4 space-y-2">
        {providers.map((provider) => {
          const rate = hasPromptCacheHeadline(provider.total) ? headlineRate(provider.total) : null
          return (
            <div key={provider.agent} className="flex items-center gap-3 text-xs">
              <span className="flex w-28 shrink-0 items-center gap-2 text-foreground">
                {isTuiAgent(provider.agent) ? <AgentIcon agent={provider.agent} size={14} /> : null}
                <span className="truncate">{providerLabel(provider.agent, t)}</span>
              </span>
              {rate === null ? (
                <>
                  <div className="h-2 flex-1 rounded-full border border-dashed border-border/60 bg-muted/40" />
                  <span className="w-24 shrink-0 text-right text-muted-foreground">
                    {noRateText(provider.total, breakdown.pending, t)}
                  </span>
                </>
              ) : (
                <>
                  <div className="h-2 flex-1 overflow-hidden rounded-full border border-border/60 bg-muted">
                    <div className="h-full bg-foreground" style={{ width: `${rate * 100}%` }} />
                  </div>
                  <span className="w-24 shrink-0 text-right tabular-nums text-foreground">
                    {formatSharePercent(rate, intlLocale)}
                  </span>
                </>
              )}
            </div>
          )
        })}
      </div>
      {breakdown.pending ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.promptCache.recording',
            'Still recording usage; these numbers may be incomplete.'
          )}
        </p>
      ) : null}
    </section>
  )
}

/** The overview's prompt cache card for the shown host; nothing while it loads or can't answer. */
export function PromptCacheOverviewCard({
  onViewBreakdown,
  refreshKey
}: {
  onViewBreakdown: () => void
  /** Bumped by the overview's Refresh, so the card asks again; a failed read keeps its last answer. */
  refreshKey: number
}): React.JSX.Element | null {
  const loaded = usePromptCacheBreakdown(refreshKey, refreshKey > 0)
  return loaded.kind === 'loaded' ? (
    <PromptCacheOverviewSummary breakdown={loaded.breakdown} onViewBreakdown={onViewBreakdown} />
  ) : null
}

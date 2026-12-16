import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  hasPromptCacheRuns,
  mergePromptCacheSummaries,
  type PromptCacheSummary
} from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import {
  PROMPT_CACHE_OTHER_AGENT,
  parsePromptCacheBreakdown,
  type PromptCacheBreakdown,
  type PromptCacheSource
} from '#shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import {
  formatPromptCacheFloor,
  formatPromptCacheRate,
  formatPromptCacheSaved
} from './prompt-cache-format'
import {
  promptCacheProviderViews,
  promptCacheReadIntent,
  promptCacheUnmeasuredRuns
} from './prompt-cache-stats-model'
import { PromptCacheItemsTable } from './PromptCacheItemsTable'
import { formatAutomationTokens } from './usage-formatters'

// A host still recording when it answered is asked again a few times.
const RECHECK_DELAY_MS = 30_000
const MAX_RECHECKS = 4

export type Loaded =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'loaded'; breakdown: PromptCacheBreakdown }

export function providerLabel(agent: string, t: Translate): string {
  if (isTuiAgent(agent)) {
    return getAgentLabel(agent)
  }
  return agent === PROMPT_CACHE_OTHER_AGENT
    ? t('auto.components.stats.PromptCacheStatsSection.otherAgents', 'Other agents')
    : agent
}

function sourceLabel(source: PromptCacheSource, t: Translate): string {
  switch (source) {
    case 'workers':
      return t('auto.components.stats.PromptCacheStatsSection.workers', 'Workers')
    case 'bots':
      return t('auto.components.stats.PromptCacheStatsSection.bots', 'Bots')
    case 'automations':
      return t('auto.components.stats.PromptCacheStatsSection.automations', 'Automations')
  }
}

const measured = (summary: PromptCacheSummary): boolean =>
  summary.first.runs + summary.resumed.runs + summary.short.runs > 0

/** Every measured run's cache tokens, short ones too. */
const cacheTokens = (
  summary: PromptCacheSummary,
  key: 'cacheReadTokens' | 'cacheWriteTokens'
): number => summary.first[key] + summary.resumed[key] + summary.short[key]

// Codex and Antigravity report no cache writes: unknown, not zero.
const NO_CACHE_WRITE_METER = ['codex', 'antigravity']

function SummaryCells({
  agent,
  summary,
  intlLocale,
  t
}: {
  agent: string
  summary: PromptCacheSummary
  intlLocale: string
  t: Translate
}): React.JSX.Element {
  if (!hasPromptCacheRuns(summary)) {
    return (
      <td colSpan={6} className="py-1 pl-2 text-right text-muted-foreground">
        {t('auto.components.stats.PromptCacheStatsSection.noRuns', 'No runs yet')}
      </td>
    )
  }
  return (
    <>
      <td className="px-2 py-1 text-right tabular-nums">
        {formatPromptCacheRate(summary.first, intlLocale)}
      </td>
      <td className="px-2 py-1 text-right tabular-nums">
        {formatPromptCacheRate(summary.resumed, intlLocale)}
      </td>
      <td className="px-2 py-1 text-right tabular-nums">
        {formatPromptCacheSaved(summary, intlLocale)}
      </td>
      <td className="px-2 py-1 text-right tabular-nums">
        {measured(summary)
          ? formatAutomationTokens(cacheTokens(summary, 'cacheReadTokens'), intlLocale)
          : '—'}
      </td>
      <td className="px-2 py-1 text-right tabular-nums">
        {measured(summary) && !NO_CACHE_WRITE_METER.includes(agent)
          ? formatAutomationTokens(cacheTokens(summary, 'cacheWriteTokens'), intlLocale)
          : '—'}
      </td>
      <td className="py-1 pl-2 text-right tabular-nums">
        {summary.unknownRuns > 0 ? summary.unknownRuns.toLocaleString(intlLocale) : '—'}
      </td>
    </>
  )
}

/** This host's prompt cache breakdown, asked again while it is still recording. `requested`: the
 *  person asked for this view, so its first read may wake an idle host; rechecks never do. */
export function usePromptCacheBreakdown(view: number, requested = false): Loaded {
  const target = useAppStoreKey('statsHost')
  const [loaded, setLoaded] = React.useState<Loaded>({ kind: 'loading' })
  // The recheck budget restarts with each new view or refresh.
  const [recheck, setRecheck] = React.useState({ view, count: 0 })
  const rechecks = recheck.view === view ? recheck.count : 0
  const pending = loaded.kind === 'loaded' && loaded.breakdown.pending
  // The next recheck waits for this round's answer, so a slow host's reply is never dropped.
  const [settled, setSettled] = React.useState<{ target: unknown; view: number; count: number }>()
  const roundSettled =
    settled?.target === target && settled.view === view && settled.count === rechecks
  React.useEffect(() => {
    if (!pending || !roundSettled || rechecks >= MAX_RECHECKS) {
      return
    }
    const timer = setTimeout(() => setRecheck({ view, count: rechecks + 1 }), RECHECK_DELAY_MS)
    return () => clearTimeout(timer)
  }, [pending, roundSettled, rechecks, view])
  React.useEffect(() => {
    let cancelled = false
    const round = { target, view, count: rechecks }
    callRuntimeRpc<unknown>(
      target,
      'automation.promptCacheStats',
      undefined,
      promptCacheReadIntent(requested, rechecks)
    ).then(
      (result) => {
        if (!cancelled) {
          setLoaded({ kind: 'loaded', breakdown: parsePromptCacheBreakdown(result) })
          setSettled(round)
        }
      },
      // A host that predates the method, or can't be reached, shows none; a failed recheck keeps
      // the last answer, still pending, so the remaining rechecks run.
      () => {
        if (!cancelled) {
          setLoaded((last) => (last.kind === 'loaded' ? last : { kind: 'unavailable' }))
          setSettled(round)
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [target, view, rechecks, requested])
  return loaded
}

/** The hit rate table for one host's breakdown. */
export function PromptCacheStatsTable({
  breakdown
}: {
  breakdown: PromptCacheBreakdown
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const providers = promptCacheProviderViews(breakdown.rows)
  const total = mergePromptCacheSummaries(providers.map((provider) => provider.total))
  const unmeasuredRuns = promptCacheUnmeasuredRuns(breakdown.rows)
  return (
    <div className="rounded-lg border border-border/50 bg-card/60 px-3 py-2">
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="w-full py-1 pr-2 text-left font-normal">
              {t('auto.components.stats.PromptCacheStatsSection.provider', 'Provider')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.promptCache.first', 'First runs')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.promptCache.resumed', 'Resumed')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.promptCache.savedColumn', 'Tokens saved')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.PromptCacheStatsSection.cacheReadColumn', 'Cache read')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.PromptCacheStatsSection.cacheWriteColumn', 'Cache write')}
            </th>
            <th className="whitespace-nowrap py-1 pl-2 text-right font-normal">
              {t('auto.components.stats.PromptCacheStatsSection.unknownColumn', 'Unknown')}
            </th>
          </tr>
        </thead>
        {providers.map((provider) => (
          <tbody key={provider.agent} className="border-t border-border/60">
            <tr className="font-medium">
              <td className="py-1 pr-2">
                <span className="flex min-w-0 items-center gap-2">
                  {isTuiAgent(provider.agent) ? (
                    <AgentIcon agent={provider.agent} size={14} />
                  ) : null}
                  <span className="truncate">{providerLabel(provider.agent, t)}</span>
                </span>
              </td>
              <SummaryCells
                agent={provider.agent}
                summary={provider.total}
                intlLocale={intlLocale}
                t={t}
              />
            </tr>
            {provider.sources.map(({ source, summary }) => (
              <tr key={source} className="text-muted-foreground">
                <td className="py-1 pl-6 pr-2">{sourceLabel(source, t)}</td>
                <SummaryCells
                  agent={provider.agent}
                  summary={summary}
                  intlLocale={intlLocale}
                  t={t}
                />
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      {breakdown.pending ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.promptCache.recording',
            'Still recording usage; these numbers may be incomplete.'
          )}
        </p>
      ) : null}
      {total.short.runs > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.promptCache.shortDetail',
            '{{count}} short runs: {{rate}} from cache, left out above.',
            {
              count: total.short.runs,
              rate: formatPromptCacheRate(total.short, intlLocale),
              defaultValue_one: '{{count}} short run: {{rate}} from cache, left out above.'
            }
          )}
        </p>
      ) : null}
      {unmeasuredRuns > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.promptCache.unmeasuredDetail',
            '{{count}} runs from agents without usage data are not shown.',
            {
              count: unmeasuredRuns,
              defaultValue_one: '{{count}} run from an agent without usage data is not shown.'
            }
          )}
        </p>
      ) : null}
    </div>
  )
}

/** Prompt cache hit rates on the shown host, per provider and split by workers, bots and automations. */
export function PromptCacheStatsSection({
  view,
  requested
}: {
  view: number
  /** The person picked this tab in this view; a later view's remount is automatic. */
  requested: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const loaded = usePromptCacheBreakdown(view, requested)
  return (
    <section className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.stats.PromptCacheStatsSection.description',
          'Share of prompt tokens served from the provider cache. Runs under {{floor}} prompt tokens are left out of the rates and tokens saved; cache read and write count every measured run.',
          { floor: formatPromptCacheFloor(intlLocale) }
        )}
      </p>
      {loaded.kind === 'loading' ? (
        <p className="text-xs text-muted-foreground">
          {t('auto.components.stats.PromptCacheStatsSection.loading', 'Loading…')}
        </p>
      ) : loaded.kind === 'unavailable' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.stats.PromptCacheStatsSection.unavailable',
            'This host can’t report prompt cache numbers.'
          )}
        </p>
      ) : (
        <>
          <PromptCacheStatsTable breakdown={loaded.breakdown} />
          <PromptCacheItemsTable items={loaded.breakdown.items} />
        </>
      )}
    </section>
  )
}

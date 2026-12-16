import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import {
  hasPromptCacheHeadline,
  hasPromptCacheRuns,
  mergePromptCacheSummaries,
  promptCacheHitRate,
  promptCacheTokensSaved,
  PROMPT_CACHE_HEADLINE_MIN_PROMPT_TOKENS,
  type PromptCacheBucket,
  type PromptCacheSummary
} from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import { formatAutomationTokens } from './automation-usage-model'
import { formatSharePercent } from '../../stats/usage-formatters'

export function formatPromptCacheRate(bucket: PromptCacheBucket): string {
  const rate = promptCacheHitRate(bucket)
  return rate === null ? '—' : formatSharePercent(rate)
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

/** One cell's headline: the first-run rate, else the resumed one; short runs only in the detail. */
export function promptCacheCellText(
  summary: PromptCacheSummary | undefined,
  /** Runs in the history, measured or not: runs without cache numbers are unknown, not none. */
  runCount: number,
  t: Translate = translate,
  intlLocale?: string
): { value: string; detail: string | null } {
  if (!summary || !hasPromptCacheRuns(summary)) {
    return {
      value:
        runCount > 0
          ? t('auto.components.automations.promptCache.unknown', 'Unknown')
          : t('auto.components.automations.promptCache.noRuns', 'No runs'),
      detail: null
    }
  }
  const first = summary.first.runs > 0
  const resumed = summary.resumed.runs > 0
  const value = first
    ? t('auto.components.automations.promptCache.firstRate', 'First {{rate}}', {
        rate: formatPromptCacheRate(summary.first)
      })
    : resumed
      ? t('auto.components.automations.promptCache.resumedRate', 'Resumed {{rate}}', {
          rate: formatPromptCacheRate(summary.resumed)
        })
      : summary.short.runs > 0
        ? t('auto.components.automations.promptCache.shortOnly', 'Short runs only')
        : t('auto.components.automations.promptCache.unknown', 'Unknown')
  const parts: string[] = []
  if (first && resumed) {
    parts.push(
      t('auto.components.automations.promptCache.resumedRate', 'Resumed {{rate}}', {
        rate: formatPromptCacheRate(summary.resumed)
      })
    )
  }
  if (first || resumed) {
    parts.push(
      t('auto.components.automations.promptCache.saved', '{{tokens}} saved', {
        tokens: formatAutomationTokens(promptCacheTokensSaved(summary), intlLocale)
      })
    )
  }
  if (summary.short.runs > 0) {
    parts.push(
      t('auto.components.automations.promptCache.shortRuns', '{{count}} under {{floor}} left out', {
        count: summary.short.runs,
        floor: formatPromptCacheFloor(intlLocale)
      })
    )
  }
  return { value, detail: parts.length > 0 ? parts.join(' · ') : null }
}

export type AutomationPromptCacheRow = {
  key: string
  kind: 'bot' | 'automation'
  label: string
  summary: PromptCacheSummary
}

/** A bot's automations on one host count as the bot; any other automation stands alone. Rows key on
 *  their host because two hosts may hold automations, or bots, with one id. */
export function automationPromptCacheRows(
  rows: readonly AutomationListRow[],
  botName: (botId: string, row: AutomationListRow) => string | null
): { rows: AutomationPromptCacheRow[]; total: PromptCacheSummary } {
  const grouped = new Map<
    string,
    Omit<AutomationPromptCacheRow, 'summary'> & {
      summaries: PromptCacheSummary[]
    }
  >()
  for (const row of rows) {
    const { automation } = row
    const summary = row.usageSummary?.promptCache
    if (!summary || !hasPromptCacheRuns(summary)) {
      continue
    }
    const botId = automation.bot?.botId
    const host = row.catalogRef
      ? automationAuthorityCatalogKey(row.catalogRef.authority)
      : 'unscoped'
    const key = botId
      ? ['bot', host, botId].map(encodeURIComponent).join('|')
      : `automation:${row.key}`
    const entry = grouped.get(key) ?? {
      key,
      kind: botId ? ('bot' as const) : ('automation' as const),
      label: botId ? (botName(botId, row) ?? automation.name) : automation.name,
      summaries: []
    }
    entry.summaries.push(summary)
    grouped.set(key, entry)
  }
  const result = [...grouped.values()].map(({ summaries, ...row }) => ({
    ...row,
    summary: mergePromptCacheSummaries(summaries)
  }))
  result.sort((a, b) => promptCacheTokensSaved(b.summary) - promptCacheTokensSaved(a.summary))
  return { rows: result, total: mergePromptCacheSummaries(result.map((row) => row.summary)) }
}

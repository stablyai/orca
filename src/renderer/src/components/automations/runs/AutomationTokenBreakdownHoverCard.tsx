import React, { useId } from 'react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { AutomationTokenBreakdown } from '../../../../../shared/automations/history/automation-token-breakdown'
import { formatAutomationTokens } from './automation-usage-model'

/** Explains a token total; renders the plain text when the run's parts are unknown. */
export function AutomationTokenBreakdownHoverCard({
  breakdown,
  children
}: {
  breakdown: AutomationTokenBreakdown | null
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const detailsId = useId()
  if (!breakdown) {
    return <>{children}</>
  }
  const rows = [
    {
      key: 'newInput',
      label: t('auto.components.automations.usage.newInput', 'New input'),
      tokens: breakdown.newInputTokens
    },
    {
      key: 'cacheRead',
      label: t('auto.components.automations.usage.cacheRead', 'Cache read'),
      tokens: breakdown.cacheReadTokens
    },
    {
      key: 'cacheWrite',
      label: t('auto.components.automations.usage.cacheWrite', 'Cache write'),
      tokens: breakdown.cacheWriteTokens
    },
    {
      key: 'output',
      label: t('auto.components.automations.usage.output', 'Output'),
      tokens: breakdown.outputTokens
    }
  ].filter((row) => row.tokens > 0)
  const mostInputFromCache =
    breakdown.cacheReadTokens > breakdown.newInputTokens + breakdown.cacheWriteTokens
  return (
    <HoverCard openDelay={200} closeDelay={100}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-describedby={detailsId}
          className="max-w-full cursor-help truncate rounded-sm align-bottom underline decoration-dotted underline-offset-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {children}
        </button>
      </HoverCardTrigger>
      {/* The card mounts after focus, too late for a screen reader to announce it. */}
      <span id={detailsId} className="sr-only">
        {rows
          .map((row) => `${row.label}: ${formatAutomationTokens(row.tokens, intlLocale)}`)
          .join(', ')}
      </span>
      <HoverCardContent align="start" side="bottom" sideOffset={6} className="w-64">
        <div className="text-xs">
          <dl className="space-y-1.5">
            {rows.map((row) => (
              <div key={row.key} className="flex items-center justify-between gap-4">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="tabular-nums">{formatAutomationTokens(row.tokens, intlLocale)}</dd>
              </div>
            ))}
          </dl>
          {mostInputFromCache ? (
            <p className="mt-2.5 border-t border-border/60 pt-2.5 text-muted-foreground">
              {t(
                'auto.components.automations.usage.cacheNote',
                'Agents send the conversation again at each step. Most of it is read from cache, which costs less.'
              )}
            </p>
          ) : null}
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}

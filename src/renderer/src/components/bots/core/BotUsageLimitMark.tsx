// A bot chat, worker or run stopped on its usage limit: the usage-limit row's amber gauge, the
// same whether Orca continues it at the reset or not; only the words and the tooltip differ.
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { StateIndicatorTooltip } from '@/components/agent/status/StateIndicatorTooltip'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { withLocalClock } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { NamedUsageLimitStop, UsageLimitStop } from '#shared/bots/core/bot-usage-limit-stop'

/** A worker row's short meta: its name keeps the room; the mark's tooltip says the rest. */
export function usageLimitStopMeta(t: Translate, stop: UsageLimitStop, locale: string): string {
  return stop.auto
    ? t('bots.usageLimit.continuesShort', 'Continues {{time}}', {
        time: formatUsageLimitResetClock(stop.at, undefined, withLocalClock(locale))
      })
    : t('bots.usageLimit.hitShort', 'Hit limit')
}

/** One line: the reassurance while Orca continues it, else whose limit stopped it. */
export function usageLimitStopTip(
  t: Translate,
  stop: Pick<NamedUsageLimitStop, 'at' | 'auto' | 'agent'>,
  locale: string
): string {
  if (stop.auto) {
    return t('bots.usageLimit.continuesTip', 'Continues automatically at {{time}}', {
      time: formatUsageLimitResetClock(stop.at, undefined, withLocalClock(locale))
    })
  }
  const agent = getAgentLabel(stop.agent)
  return t('bots.usageLimit.hitTip', '{{agent}} hit its usage limit · resets {{time}}', {
    agent,
    time: formatUsageLimitResetClock(stop.at, undefined, withLocalClock(locale))
  })
}

/** The sidebar badge's two-line tip: what happened, then when it resumes (or resets, when Orca won't
 *  continue it). */
export type UsageLimitStopBadgeTip = { title: string; detail: string }

export function usageLimitStopBadgeTip(
  t: Translate,
  stop: UsageLimitStop,
  now: number,
  locale: string
): UsageLimitStopBadgeTip {
  // The app's language, not the OS's, so the date reads like the words around it.
  const time = formatUsageLimitResetClock(stop.at, now, withLocalClock(locale))
  return {
    title: t('bots.usageLimit.reachedTitle', 'Usage limit reached'),
    detail: stop.auto
      ? t('bots.usageLimit.resumesDetail', 'Resumes {{time}}', { time })
      : t('bots.usageLimit.resetsDetail', 'Resets {{time}}', { time })
  }
}

export function UsageLimitStopMark({
  stop,
  className
}: {
  stop: Pick<NamedUsageLimitStop, 'at' | 'auto' | 'agent'>
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const tip = usageLimitStopTip(t, stop, useIntlLocale())
  return (
    <StateIndicatorTooltip label={tip}>
      <span role="img" aria-label={tip} className="inline-flex shrink-0">
        <GaugeMaxIcon className={cn('size-3 text-status-warning', className)} />
      </span>
    </StateIndicatorTooltip>
  )
}

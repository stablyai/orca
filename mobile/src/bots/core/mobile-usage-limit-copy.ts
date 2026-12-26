// The phone's one way to say when a usage limit lifts, for agent rows, Home and chat.
import type { UsageLimitStop } from '../../../../src/shared/bots/core/bot-usage-limit-stop'
import type { Translate } from '../../i18n/mobile-i18n'

const WEEK_MS = 6 * 24 * 60 * 60_000

/** "1:40 AM" today, "Tue 1:40 AM" within the week, else "Nov 24". */
export function mobileUsageLimitClock(at: number, now: number, intlLocale: string): string {
  return createMobileUsageLimitClock(now, intlLocale)(at)
}

/** One set of formatters for a list sharing the same clock and locale. */
export function createMobileUsageLimitClock(
  now: number,
  intlLocale: string
): (at: number) => string {
  const today = new Date(now).toDateString()
  let time: Intl.DateTimeFormat | undefined
  let weekday: Intl.DateTimeFormat | undefined
  let date: Intl.DateTimeFormat | undefined
  return (at) => {
    if (new Date(at).toDateString() === today) {
      time ??= new Intl.DateTimeFormat(intlLocale, { hour: 'numeric', minute: '2-digit' })
      return time.format(at)
    }
    if (Math.abs(at - now) < WEEK_MS) {
      weekday ??= new Intl.DateTimeFormat(intlLocale, {
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit'
      })
      return weekday.format(at)
    }
    date ??= new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' })
    return date.format(at)
  }
}

/** "Continues 1:40 AM", or "Hit limit · resets 1:40 AM" when Orca won't continue it. */
export function mobileUsageLimitStopText(
  stop: UsageLimitStop,
  now: number,
  t: Translate,
  intlLocale: string
): string {
  const time = mobileUsageLimitClock(stop.at, now, intlLocale)
  return stop.auto
    ? t('bots.usageLimit.continues', 'Continues {{time}}', { time })
    : t('bots.usageLimit.hitLimit', 'Hit limit · resets {{time}}', { time })
}

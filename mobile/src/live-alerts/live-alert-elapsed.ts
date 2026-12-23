/** Elapsed-time text for the live card, replacing a native chronometer. */
import { translate } from '../i18n/mobile-i18n'

/** Coarse on purpose: the text changes once a minute, so the card is not reposted every tick. */
export function elapsedBucketMs(elapsedMs: number): number {
  if (elapsedMs < 60_000) {
    return 0
  }
  return Math.floor(elapsedMs / 60_000) * 60_000
}

/** "1 min", "12 min", "1 h 5 min"; empty under a minute so a fresh card shows no timer. */
export function formatElapsed(elapsedMs: number): string {
  if (elapsedMs < 60_000) {
    return ''
  }
  const minutes = Math.floor(elapsedMs / 60_000)
  if (minutes < 60) {
    return translate('liveAlerts.elapsed.minutes', '{{count}} min', { count: minutes })
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0
    ? translate('liveAlerts.elapsed.hours', '{{count}} h', { count: hours })
    : translate('liveAlerts.elapsed.hoursMinutes', '{{hours}} h {{minutes}} min', {
        hours,
        minutes: rest
      })
}

/**
 * The line shown under the status while an agent works. ColorOS 17 strips body copy from a
 * promoted card that carries a native chronometer, so the elapsed time is part of the text.
 */
export function withElapsed(line: string, elapsedMs: number): string {
  const elapsed = formatElapsed(elapsedMs)
  return elapsed ? `${line} · ${elapsed}` : line
}

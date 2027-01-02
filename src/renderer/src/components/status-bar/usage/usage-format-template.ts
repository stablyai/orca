import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { Translate } from '@/i18n/use-translate'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import {
  clampUsedPercent,
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { formatPrepaidBalanceSummary } from '#shared/agent-usage/display/prepaid-balance-format'
import { formatCompactResetDuration, formatWindowLabel } from './rate-limit-window-localized-label'
import { formatPlanLabel } from '@/lib/provider-accounts/usage-roster-formatting'

type UsageFormatValues = Record<string, string>

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_.]+)\}/g
// Why: one level of brackets only — nested optional groups aren't worth the parsing cost for a footer string.
const OPTIONAL_GROUP_RE = /\[([^[\]]*)\]/g

/** Replaces known `{key}` placeholders; unknown ones are left verbatim. */
function substitute(text: string, values: UsageFormatValues): string {
  return text.replace(PLACEHOLDER_RE, (match, key: string) =>
    Object.hasOwn(values, key) ? values[key] : match
  )
}

/** Renders `{key}` placeholders; `[...]` groups vanish when any known placeholder inside is empty.
 *  Whitespace is the author's: nothing is collapsed or trimmed, so render it with `whitespace-pre`. */
export function renderUsageFormatTemplate(template: string, values: UsageFormatValues): string {
  const withGroups = template.replace(OPTIONAL_GROUP_RE, (match, inner: string) => {
    const keys = [...inner.matchAll(PLACEHOLDER_RE)].map((m) => m[1])
    if (keys.length === 0) {
      return match
    }
    const missing = keys.some((key) => Object.hasOwn(values, key) && values[key] === '')
    return missing ? '' : substitute(inner, values)
  })
  return substitute(withGroups, values)
}

export function renderKimiBalanceTemplate(
  template: string,
  balance: string,
  t: Translate,
  locale: string
) {
  const values = buildUsageFormatValues(
    { provider: 'kimi', session: null, weekly: null, status: 'ok', error: null, updatedAt: 0 },
    { display: 'used', t, locale }
  )
  const text = renderUsageFormatTemplate(template, { ...values, provider: 'Kimi API', balance })
  return text.includes(balance) && !text.includes('{') ? text : balance
}

type UsageFormatValueOptions = {
  display: UsagePercentageDisplay
  now?: number
  t: Translate
  /** Test hook; production uses the viewer's zone. */
  timeZone?: string
  locale: string
}

function pickAntigravityWindow(
  buckets: NonNullable<ProviderRateLimits['buckets']>,
  minutes: number
): RateLimitWindow | null {
  let tightest: RateLimitWindow | null = null
  for (const bucket of selectAntigravitySummaryBuckets(buckets)) {
    if (
      bucket.windowMinutes === minutes &&
      (!tightest || clampUsedPercent(bucket.usedPercent) > clampUsedPercent(tightest.usedPercent))
    ) {
      tightest = bucket
    }
  }
  return tightest
}

const MONTHLY_WINDOW_MINUTES = 43200
// Calendar billing cycles (e.g. Cursor) span 28–31 days, with up to ±1h DST shift.
const MIN_MONTHLY_WINDOW_MINUTES = 28 * 24 * 60 - 60
const MAX_MONTHLY_WINDOW_MINUTES = 31 * 24 * 60 + 60

function matchesTemplateWindowMinutes(windowMinutes: number, minutes: number | null): boolean {
  if (minutes === MONTHLY_WINDOW_MINUTES) {
    return (
      windowMinutes >= MIN_MONTHLY_WINDOW_MINUTES && windowMinutes <= MAX_MONTHLY_WINDOW_MINUTES
    )
  }
  return minutes === null || windowMinutes === minutes
}

const WINDOW_KEYS: readonly [
  key: string,
  minutes: number | null,
  pick: (p: ProviderRateLimits) => RateLimitWindow | null | undefined
][] = [
  ['5h', 300, (p) => p.session],
  ['7d', 10080, (p) => p.weekly],
  ['fable', null, (p) => p.fableWeekly],
  // Codex Free/Go report their only (30-day) window in the session slot.
  ['30d', MONTHLY_WINDOW_MINUTES, (p) => p.monthly ?? p.session]
]

function resolveTemplateWindow(
  p: ProviderRateLimits,
  minutes: number | null,
  pick: (p: ProviderRateLimits) => RateLimitWindow | null | undefined
): RateLimitWindow | null {
  const candidate =
    p.provider === 'antigravity' && p.buckets?.length && (minutes === 300 || minutes === 10080)
      ? pickAntigravityWindow(p.buckets, minutes)
      : pick(p)
  return candidate && matchesTemplateWindowMinutes(candidate.windowMinutes, minutes)
    ? candidate
    : null
}

/** Reset timestamps for every window placeholder a template can read, so countdown clocks stay aligned. */
export function getUsageFormatResetTimestamps(
  p: ProviderRateLimits
): (number | null | undefined)[] {
  return WINDOW_KEYS.map(([, minutes, pick]) => resolveTemplateWindow(p, minutes, pick)?.resetsAt)
}

/** Window percentage in the user's Used/Remaining preference. */
function percent(window: RateLimitWindow, display: UsagePercentageDisplay): string {
  return `${getDisplayedUsagePercentage(window.usedPercent, display)}%`
}

/** Reset time as a 24h clock string in the viewer's zone. */
function resetClock(resetsAt: number, options: UsageFormatValueOptions): string {
  return new Intl.DateTimeFormat(options.locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: options.timeZone
  }).format(resetsAt)
}

/** Time left, or the period's name once the reset passed, so `({5h.reset})` never reads "now" or "()". */
function resetLabel(resetsAt: number, windowMinutes: number, now: number, t: Translate): string {
  if (resetsAt > now) {
    return formatCompactResetDuration(resetsAt - now, t)
  }
  return windowMinutes > 0 ? formatWindowLabel(windowMinutes) : ''
}

/** Every placeholder the footer template can reference, empty string when the provider lacks it. */
export function buildUsageFormatValues(
  p: ProviderRateLimits,
  options: UsageFormatValueOptions
): UsageFormatValues {
  const now = options.now ?? Date.now()
  const values: UsageFormatValues = {
    provider: getProviderDisplayName(p.provider),
    plan: formatPlanLabel(p.planType, p.provider) ?? ''
  }
  for (const [key, minutes, pick] of WINDOW_KEYS) {
    const window = resolveTemplateWindow(p, minutes, pick)
    values[key] = window ? percent(window, options.display) : ''
    // Why: Intl date formatting throws on an unrepresentable time; treat it as a missing reset.
    const resetsAt = window ? validResetAt(window.resetsAt) : null
    values[`${key}.reset`] =
      window && resetsAt != null ? resetLabel(resetsAt, window.windowMinutes, now, options.t) : ''
    values[`${key}.resetAt`] = resetsAt != null ? resetClock(resetsAt, options) : ''
  }
  values.buckets = (p.buckets ?? [])
    .map((bucket) => `${bucket.name} ${percent(bucket, options.display)}`)
    .join(' · ')
  values.balance = p.prepaidBalance
    ? formatPrepaidBalanceSummary(p.prepaidBalance, options.locale)
    : ''
  return values
}

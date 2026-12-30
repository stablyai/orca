import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WEEKLY_WINDOW_MINUTES } from '#shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatWindowLabel } from '../../status-bar/usage/rate-limit-window-localized-label'

const PROVIDERS_WITH_KNOWN_LIMITS = ['claude', 'codex', 'antigravity'] as const
export type KnownLimitsProvider = (typeof PROVIDERS_WITH_KNOWN_LIMITS)[number]

export function knownLimitsProvider(
  provider: ProviderRateLimits['provider'] | undefined
): KnownLimitsProvider | null {
  return PROVIDERS_WITH_KNOWN_LIMITS.find((known) => known === provider) ?? null
}

const ACCOUNT_USAGE_GRID_CLASS =
  'inline-grid w-max max-w-full min-w-48 grid-cols-[minmax(min-content,auto)_minmax(1rem,1fr)_minmax(4rem,auto)] gap-x-1.5 gap-y-1 text-xs tabular-nums @max-[340px]/providers:w-full @max-[340px]/providers:min-w-0'

// Under 670px usage has a line of its own, so longer words widen it to the left, not into the bars.
const WHOLE_BAR_CLASS =
  '@min-[340px]/providers:@max-[670px]/providers:grid-cols-[minmax(min-content,auto)_minmax(4.5rem,1fr)_minmax(4rem,auto)]'
const WHOLE_ANTIGRAVITY_BAR_CLASS =
  '@min-[340px]/providers:@max-[670px]/providers:grid-cols-[minmax(min-content,auto)_minmax(3.5rem,1fr)_minmax(4rem,auto)]'

/** The columns for a limit's name, bar and percentage; bars are as wide as with English words. */
export function accountUsageGridClass(provider: KnownLimitsProvider | null): string {
  return cn(
    ACCOUNT_USAGE_GRID_CLASS,
    provider && (provider === 'antigravity' ? WHOLE_ANTIGRAVITY_BAR_CLASS : WHOLE_BAR_CLASS)
  )
}

/** A limit without a reading keeps its label and place, so rows line up and nothing reads as 0%. */
export function EmptyAccountLimit({
  label,
  reading = false
}: {
  label: string
  reading?: boolean
}): React.JSX.Element {
  return (
    <span className="col-span-3 grid min-w-0 grid-cols-subgrid items-center text-left text-muted-foreground">
      <span className="min-w-11 wrap-break-word">{label}</span>
      <span aria-hidden="true" className="block h-1 w-full rounded-full bg-foreground/10" />
      <span className="text-right">{reading ? '…' : '—'}</span>
    </span>
  )
}

/** The limits of an account Orca has no reading for: "…" while it reads, "—" when there is none.
 *  `reason` says why on hover; the account's details say it to keyboard and touch. */
export function EmptyAccountUsage({
  provider,
  reason,
  loading = false
}: {
  provider: KnownLimitsProvider
  reason: string
  loading?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const session = formatWindowLabel(300)
  const labels =
    provider === 'antigravity'
      ? [`Gemini ${session}`, `Gemini ${formatWindowLabel(WEEKLY_WINDOW_MINUTES)}`]
      : [t('auto.components.status.bar.tooltip.252c096536', 'Weekly'), session]
  return (
    <span
      title={reason}
      className={cn(accountUsageGridClass(provider), loading && 'motion-safe:animate-pulse')}
    >
      {labels.map((label) => (
        <EmptyAccountLimit key={label} label={label} reading={loading} />
      ))}
      <span className="sr-only">{reason}</span>
    </span>
  )
}

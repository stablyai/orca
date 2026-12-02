import { useAppStore } from '@/store/index'
import { resolveStatusBarUsageTemplate } from '../../../../../shared/status-bar/status-bar-usage-format'
import { buildUsageFormatValues, renderUsageFormatTemplate } from './usage-format-template'
import { AlertTriangle } from 'lucide-react'
import React from 'react'
import { useSectionOnScreen } from '../../right-sidebar/source-control/panel/section-viewport-presence'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  type UsagePercentageDisplay,
  clampUsedPercent,
  getDisplayedUsagePercentage
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import { formatCreditCount } from '../../../../../shared/agent-usage/display/credit-count-format'
import { ProviderIcon } from './provider-usage-panel'
import { USAGE_WARNING_PERCENT } from './usage-health-tone'
import { UsageBar } from './usage-meter'
import { UsageErrorAlert, getUsageChipDescription } from './UsageErrorAlert'
import {
  getProviderUsageStatusLabel,
  isUsageStatusNotice,
  isUsageWaitingForCli
} from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import { getTightestUsageSection, getUsageHeadlineSection } from './usage-headline-sections'
import { formatBareUsagePercentage, formatUsagePercentageLabel } from './usage-percentage-label'
import { formatUsageChipTitle } from './usage-chip-title'
import { translate } from '@/i18n/i18n'
import { useTranslate, useIntlLocale, type Translate } from '@/i18n/use-translate'
import { getStatusBarUsageSections } from '../composition/status-bar-usage-sections'
import { copilotUnconfirmedLabel } from '../../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { GroupedPoolUsage } from './usage-grouped-pools'
import { formatStatusBarSectionLabel } from './usage-pool-label'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { useNow } from '@/lib/window-activity/use-now'

const CALM_STALE_USAGE_MAX_AGE_MS = 30 * 60_000

function MiniBar({
  usedPct,
  display
}: {
  usedPct: number
  display: UsagePercentageDisplay
}): React.JSX.Element {
  // Why plain: usage is colored only inside a provider's details card, never in the status bar.
  return <UsageBar usedPercent={usedPct} display={display} className="h-[6px] w-[48px] shrink-0" />
}

function WindowLabel({
  w,
  label,
  display,
  showLabel = true,
  labelFirst = false,
  compact = false,
  spellRemaining = false
}: {
  w: RateLimitWindow
  label: string
  display: UsagePercentageDisplay
  showLabel?: boolean
  labelFirst?: boolean
  /** Compact bar: a regular-weight bright number with a smaller unit at 70% of its color. */
  compact?: boolean
  /** Say "left" on the chip. The row's Used/Remaining label stays the global choice. */
  spellRemaining?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const text = spellRemaining
    ? formatUsagePercentageLabel(w.usedPercent, 'remaining', t)
    : formatBareUsagePercentage(w.usedPercent, display, t)
  if (compact) {
    const value = String(getDisplayedUsagePercentage(w.usedPercent, display))
    const at = text.indexOf(value)
    const unit = (part: string) =>
      part.trim() ? <span className="text-[0.82em] opacity-70">{part}</span> : part
    return (
      <span className="tabular-nums">
        {showLabel && labelFirst ? (
          <span className="text-muted-foreground">{`${label} `}</span>
        ) : (
          ''
        )}
        {at === -1 ? (
          <span className="text-foreground">{text}</span>
        ) : (
          <span className="text-foreground">
            {unit(text.slice(0, at))}
            {value}
            {unit(text.slice(at + value.length))}
          </span>
        )}
        {showLabel && !labelFirst ? (
          <span className="text-muted-foreground">{` ${label}`}</span>
        ) : (
          ''
        )}
      </span>
    )
  }
  return (
    <span className="tabular-nums">
      {showLabel && labelFirst ? `${label} ` : ''}
      {text}
      {showLabel && !labelFirst ? ` ${label}` : ''}
    </span>
  )
}

// Share badge markup and data detection between the roster trigger and provider details.
export function ProviderLetterBadge({ p }: { p: ProviderRateLimits }): React.JSX.Element {
  const hasData = Boolean(p.session || p.weekly || p.fableWeekly || p.monthly || p.buckets?.length)
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground">
      <span
        className={`inline-block h-2 w-2 rounded-full ${hasData ? 'bg-muted-foreground/60' : 'bg-muted-foreground/30'}`}
      />
      {getProviderLetter(p.provider)}
    </span>
  )
}

/**
 * A provider at 80%+ used keeps its chip when the status bar runs out of room, whatever % display
 * the user chose. Why 80: the status bar's original threshold; it drives collapsing, not color.
 */
export function isUsageUrgent(p: ProviderRateLimits): boolean {
  const tightest = getTightestUsageSection(p, undefined, 'all')
  return tightest !== null && clampUsedPercent(tightest.window.usedPercent) >= USAGE_WARNING_PERCENT
}

function getProviderLetter(provider: ProviderRateLimits['provider']): string {
  switch (provider) {
    case 'claude':
      return 'C'
    case 'opencode-go':
      return 'O'
    case 'kimi':
      return 'K'
    case 'antigravity':
      return 'A'
    case 'minimax':
      return 'M'
    case 'grok':
      return 'R'
    case 'cursor':
      return 'U'
    case 'zcode':
      return 'Z'
    case 'muse':
      return 'S'
    case 'copilot':
      // C is Claude and U is Cursor. P is unused and is the readable letter in Copilot.
      return 'P'
    case 'codex':
      return 'X'
  }
}

// Treat 99.5% as capped to tolerate rounding before revealing spendable overage.
const CAP_THRESHOLD_PERCENT = 99.5

function isExtraUsageActive(p: ProviderRateLimits): boolean {
  if (
    !p.extraUsage ||
    !p.extraUsage.enabled ||
    (p.extraUsage.unit === 'currency' &&
      (p.extraUsage.balance === null || p.extraUsage.balance <= 0))
  ) {
    return false
  }
  return [p.session, p.weekly, p.monthly, p.fableWeekly].some(
    (w) => w != null && clampUsedPercent(w.usedPercent) >= CAP_THRESHOLD_PERCENT
  )
}

function formatCompactExtraUsage(
  balance: ProviderRateLimits['extraUsage'],
  t: Translate = translate
): string {
  if (!balance) {
    return ''
  }
  if (balance.unit === 'credits') {
    return balance.unlimited
      ? t('auto.components.status.bar.StatusBar.4025a6f62f', 'Unlimited')
      : t('auto.components.status.bar.StatusBar.a95969101f', '{{value0}} credits', {
          value0: formatCreditCount(balance.balance)
        })
  }
  return balance.balance === null
    ? ''
    : t('auto.components.status.bar.StatusBar.4fba7dc1e7', '{{value0}} bal', {
        value0: formatCurrencyAmount(balance.balance, balance.currencyCode)
      })
}

function CustomUsageText({
  template,
  limits,
  display,
  now
}: {
  template: string
  limits: ProviderRateLimits
  display: UsagePercentageDisplay
  now: number
}): React.JSX.Element {
  const locale = useIntlLocale()
  return (
    <span className="whitespace-pre tabular-nums">
      {renderUsageFormatTemplate(
        template,
        buildUsageFormatValues(limits, { display, now, locale })
      )}
    </span>
  )
}

type ProviderSegmentProps = {
  p: ProviderRateLimits | null
  /** Narrow bar: one percentage per window, no mini bar or status text. */
  compact?: boolean
  display: UsagePercentageDisplay
  mode?: StatusBarUsageMode
  /** The user's usage setting; the compact look follows it, not the width-driven `mode`. */
  barMode?: StatusBarUsageMode
  /** Remote host the readings come from; the chip tooltip would otherwise hide the row's. */
  hostLabel?: string
  countdownActive?: boolean
  /** Off-layout copy read only for its width: tooltips can't change width, so it builds none. */
  measuring?: boolean
}

/** A chip in the clipping status bar row: clipped chips stop their countdown wakes. */
export function ClippedRowProviderSegment(props: ProviderSegmentProps): React.JSX.Element {
  const [ref, onScreen] = useSectionOnScreen('viewport')
  return (
    <span ref={ref} className="inline-flex items-center">
      <ProviderSegment {...props} countdownActive={onScreen} />
    </span>
  )
}

export function ProviderSegment({
  p,
  compact = false,
  display,
  mode = 'verbose',
  barMode = mode,
  hostLabel,
  countdownActive = true,
  measuring = false
}: ProviderSegmentProps): React.JSX.Element {
  const t = useTranslate()
  const provider = p?.provider ?? 'claude'
  const usageFormat = useAppStore((state) => state.statusBarUsageFormat)
  const template = resolveStatusBarUsageTemplate(usageFormat, provider)
  // A shared template can name every bucket and the global Used/Remaining choice.
  // Copilot stays on the unconfirmed sentence, so a template cannot turn it into a percentage.
  const chipTemplate = provider === 'copilot' ? null : template
  const statusLabel = p ? getProviderUsageStatusLabel(p, t) : ''
  // Why: not a problem; the CLI updates its own login the next time it runs.
  const calm = p ? isUsageWaitingForCli(p) : false
  const calmClock = useNow(60_000, calm && p?.status === 'error')
  const tightest = p
    ? mode === 'compact'
      ? getUsageHeadlineSection(p, t, 'all')
      : getTightestUsageSection(p, t, 'all')
    : null
  const sections = getStatusBarUsageSections(p, mode, t)
  const groupedBuckets = sections.map((section) => section.window).filter(isGroupedUsagePool)
  // Copilot's chip is remaining AI credits. Details keep the Used/Left toggle.
  const chipDisplay = provider === 'copilot' ? 'remaining' : display
  const meterWindow =
    provider === 'copilot' ? (sections[0]?.window ?? null) : (tightest?.window ?? null)
  const hasChipWindow = provider === 'copilot' ? meterWindow != null : tightest != null
  const showLabels = mode === 'verbose' || !compact
  // Why: gate only the clock, never the label, so visibility can't change width and re-trigger itself.
  const now = useResetCountdownClock(
    !countdownActive
      ? []
      : chipTemplate && p
        ? [p.session?.resetsAt, p.weekly?.resetsAt, p.fableWeekly?.resetsAt, p.monthly?.resetsAt]
        : mode === 'verbose'
          ? groupedBuckets
              .filter((bucket) => clampUsedPercent(bucket.usedPercent) >= USAGE_WARNING_PERCENT)
              .map((bucket) => bucket.resetsAt)
          : []
  )

  const compactBar = barMode === 'compact'

  // Why static: unfocused windows never poll, so a pending chip's pulse would redraw the compositor indefinitely.
  if (!p || p.status === 'idle' || (p.status === 'fetching' && !hasChipWindow)) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <ProviderIcon provider={provider} size={12} />
        <span>···</span>
      </span>
    )
  }

  if (provider === 'copilot') {
    const unconfirmed = copilotUnconfirmedLabel(t)
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground" title={unconfirmed}>
        <ProviderIcon provider={provider} size={12} />
        <span className="text-[11px] font-medium">{unconfirmed}</span>
        {p.status === 'ok' && !hasChipWindow ? <span>--</span> : null}
      </span>
    )
  }

  if (p.status === 'unavailable') {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground/50">
        <ProviderIcon provider={provider} size={12} /> --
      </span>
    )
  }

  const description = getUsageChipDescription(p, t)
  if (description) {
    // Why "--", not the alert: not set up, unavailable and similar states are not failures to fix.
    if (isUsageStatusNotice(p)) {
      return (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <ProviderIcon provider={provider} size={12} />
          --
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <UsageErrorAlert label={description} />
        <ProviderIcon provider={provider} size={12} />
      </span>
    )
  }

  // Why text: nothing left to show. Kept Chat or Completions still need the warning.
  if (p.status === 'error' && !hasChipWindow && !tightest) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <ProviderIcon provider={provider} size={12} />
        {!compact && <span className="text-[11px] font-medium">{statusLabel}</span>}
      </span>
    )
  }

  // Why: calm is honest only while the kept bars are recent; old ones still deserve the warning.
  // A notice (e.g. no subscription) is not a failure, so its kept bars never carry the alert.
  const isStale =
    p.status === 'error' &&
    !isUsageStatusNotice(p) &&
    (!calm || calmClock - p.updatedAt > CALM_STALE_USAGE_MAX_AGE_MS)
  const showBalance = isExtraUsageActive(p)
  const showGroupedPools =
    mode === 'verbose' && groupedBuckets.length > 0 && groupedBuckets.length === sections.length
  const sectionPoolLabels =
    !template && !showGroupedPools && mode !== 'compact' && p.buckets?.length
      ? createPoolGroupLabelIndex(p.buckets)
      : undefined

  // Why the form, not barMode: a narrow Detailed chip is a bare percent too, so it needs the name.
  const compactTitle =
    mode === 'compact' && hasChipWindow && !measuring
      ? [formatUsageChipTitle(p, sections[0], chipDisplay, t), hostLabel].filter(Boolean).join('\n')
      : undefined

  return (
    <span
      className={
        compactBar ? 'inline-flex items-center gap-[5px]' : 'inline-flex items-center gap-1.5'
      }
      title={compactTitle}
    >
      <ProviderIcon provider={provider} size={12} />
      {!chipTemplate && mode === 'verbose' && meterWindow && !compact ? (
        <MiniBar usedPct={clampUsedPercent(meterWindow.usedPercent)} display={chipDisplay} />
      ) : null}
      {chipTemplate ? (
        <CustomUsageText template={chipTemplate} limits={p} display={display} now={now} />
      ) : showGroupedPools ? (
        <GroupedPoolUsage
          visibleBuckets={groupedBuckets}
          allBuckets={p.buckets ?? []}
          display={display}
          now={now}
        />
      ) : (
        sections.map((section, index) => (
          <React.Fragment key={section.key}>
            {index > 0 ? <span className="text-muted-foreground">·</span> : null}
            <WindowLabel
              w={section.window}
              label={
                mode === 'compact'
                  ? section.label
                  : formatStatusBarSectionLabel(p, section, now, t, sectionPoolLabels)
              }
              display={chipDisplay}
              spellRemaining={provider === 'copilot'}
              showLabel={showLabels && section.label !== '' && !(compactBar && section.labelFirst)}
              labelFirst={section.labelFirst}
              compact={compactBar}
            />
          </React.Fragment>
        ))
      )}
      {!template && showBalance && p.extraUsage ? (
        <>
          <span className="text-muted-foreground">·</span>
          <span className="tabular-nums">{formatCompactExtraUsage(p.extraUsage, t)}</span>
        </>
      ) : null}
      {isStale && <AlertTriangle size={11} className="text-muted-foreground/80" />}
    </span>
  )
}

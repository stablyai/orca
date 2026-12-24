import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveStatusBarUsageTemplate } from '../../../../../shared/status-bar/status-bar-usage-format'
import {
  buildUsageFormatValues,
  getUsageFormatResetTimestamps,
  renderUsageFormatTemplate
} from './usage-format-template'
import { AlertTriangle } from 'lucide-react'
import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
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
import {
  getProviderDisplayName,
  isSpendWithoutLimit,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { ProviderIcon } from './provider-usage-labels'
import { USAGE_WARNING_PERCENT } from './usage-health-tone'
import { UsageBar } from './usage-meter'
import { UsageErrorAlert, getUsageChipDescription } from './UsageErrorAlert'
import {
  getProviderUsageStatusLabel,
  isUsageStatusNotice,
  isUsageWaitingForCli
} from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import { getTightestUsageSection, getUsageHeadlineSection } from './usage-headline-sections'
import { formatBareUsagePercentage } from './usage-percentage-label'
import { getEarlierReadingLabel } from '../../../../../shared/agent-usage/status-copy/earlier-reading-copy'
import { formatUsageChipTitle } from './usage-chip-title'
import { ApiSpendChip } from './ApiSpendChip'
import { formatBalanceOnlyLabel, formatCompactExtraUsage } from './format-compact-extra-usage'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import {
  getStatusBarCountdownResetTimestamps,
  getStatusBarUsageSections
} from '../composition/status-bar-usage-sections'
import { GroupedPoolUsage } from './usage-grouped-pools'
import { formatStatusBarSectionLabel } from './usage-pool-label'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { useNow } from '@/lib/window-activity/use-now'
import {
  StackedUsageRing,
  StackedUsageUnits,
  getStackedUsageResetTimestamps,
  getStackedUsageUnits,
  getTightestStackedUnit
} from './StatusBarStackedUsage'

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
  compact = false
}: {
  w: RateLimitWindow
  label: string
  display: UsagePercentageDisplay
  showLabel?: boolean
  labelFirst?: boolean
  /** Compact bar: a regular-weight bright number with a smaller unit at 70% of its color. */
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const text = formatBareUsagePercentage(w.usedPercent, display, t)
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
  const hasData = hasUsageData(p)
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
    case 'gemini':
      return 'G'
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
    case 'copilot':
      return 'P'
    case 'zcode':
      return 'Z'
    case 'muse':
      return 'S'
    case 'deepseek':
      return 'D'
    case 'mistral-vibe':
      return 'V'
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

function CustomUsageText({
  template,
  limits,
  display,
  now
}: {
  template: string
  limits: ProviderRateLimits
  display: UsagePercentageDisplay
  now?: number
}): React.JSX.Element {
  const locale = useIntlLocale()
  const t = useTranslate()
  return (
    <span className="whitespace-pre tabular-nums">
      {renderUsageFormatTemplate(
        template,
        buildUsageFormatValues(limits, { display, now, locale, t })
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
  const intlLocale = useIntlLocale()
  const provider = p?.provider ?? 'claude'
  const usageFormat = useAppStoreKey('statusBarUsageFormat')
  const template = resolveStatusBarUsageTemplate(usageFormat, provider)
  const statusLabel = p ? getProviderUsageStatusLabel(p, t) : ''
  // Why: not a problem; the CLI updates its own login the next time it runs.
  const calm = p ? isUsageWaitingForCli(p) : false
  const calmClock = useNow(60_000, calm && p?.status === 'error')
  const tightest = p
    ? mode === 'compact' || p.provider === 'antigravity' || p.provider === 'claude'
      ? getUsageHeadlineSection(p, t, 'all')
      : getTightestUsageSection(p, t, 'all')
    : null
  const showLabels = mode === 'verbose' || !compact
  // Stacked bars (Detailed) and the dual ring (Compact) need a short/long window pair to draw.
  const stackedUnits = p && !template && !p.apiSpend ? getStackedUsageUnits(p, t) : []
  const showStacked = mode === 'verbose' && !compact && stackedUnits.length > 0
  const ringUnit = mode === 'compact' ? getTightestStackedUnit(stackedUnits) : null
  // Why: gate only the clock, never the label, so visibility can't change width and re-trigger itself.
  const now = useResetCountdownClock(
    !p
      ? []
      : template
        ? getUsageFormatResetTimestamps(p)
        : showStacked
          ? getStackedUsageResetTimestamps(stackedUnits)
          : getStatusBarCountdownResetTimestamps(p, mode),
    countdownActive
  )
  const activeNow = countdownActive ? now : undefined
  // Why: measuring copies have no clock, so they measure the widest form a lifting block returns to.
  const sections = getStatusBarUsageSections(p, mode, t, activeNow, !measuring)
  const groupedBuckets = sections.map((section) => section.window).filter(isGroupedUsagePool)

  const compactBar = barMode === 'compact'
  const chipClass = compactBar
    ? 'inline-flex items-center gap-[5px]'
    : 'inline-flex items-center gap-1.5'
  const hasData = p ? hasUsageData(p) || Boolean(p.apiSpend) : false

  // Why static: unfocused windows never poll, so a pending chip's pulse would redraw the compositor indefinitely.
  if (!p || p.status === 'idle' || (p.status === 'fetching' && !hasData)) {
    return (
      <span className={`${chipClass} text-muted-foreground`}>
        <ProviderIcon provider={provider} size={12} />
        <span>{provider === 'antigravity' ? '--' : '···'}</span>
      </span>
    )
  }

  const description = getUsageChipDescription(p, t)
  const chipTitle =
    description && !measuring ? [description, hostLabel].filter(Boolean).join('\n') : undefined

  // Why before "--": an API-key login has no plan windows, so today's spend from local logs stands in.
  if (p.apiSpend) {
    return (
      <ApiSpendChip
        p={p}
        spend={p.apiSpend}
        className={chipClass}
        compact={compact}
        compactBar={compactBar}
        hostLabel={hostLabel}
        measuring={measuring}
      />
    )
  }

  const chatBilling = antigravityChatBillingSource(p.usageMetadata?.chatBilledMethod, t)
  if (chatBilling) {
    const title = [`${getProviderDisplayName(provider)} · ${chatBilling.label}`, hostLabel]
    return (
      <span className={chipClass} title={measuring ? undefined : title.filter(Boolean).join('\n')}>
        <ProviderIcon provider={provider} size={12} />
        <span>{compact ? chatBilling.short : chatBilling.name}</span>
      </span>
    )
  }

  if (p.status === 'unavailable') {
    return (
      <span className={`${chipClass} text-muted-foreground`} title={chipTitle}>
        <ProviderIcon provider={provider} size={12} />
        <span>--</span>
      </span>
    )
  }

  if (description) {
    // Why "--", not the alert: not set up, unavailable and similar states are not failures to fix.
    if (isUsageStatusNotice(p)) {
      return (
        <span className={`${chipClass} text-muted-foreground`} title={chipTitle}>
          <ProviderIcon provider={provider} size={12} />
          <span>--</span>
        </span>
      )
    }
    return (
      <span className={`${chipClass} text-muted-foreground`} title={chipTitle}>
        <ProviderIcon provider={provider} size={12} />
        <UsageErrorAlert label={description} />
      </span>
    )
  }

  // Why text: only a calm CLI wait reaches here, and it is not a problem to flag.
  if (p.status === 'error' && !hasData) {
    return (
      <span className={`${chipClass} text-muted-foreground`}>
        <ProviderIcon provider={provider} size={12} />
        {!compact && <span className="text-[11px] font-medium">{statusLabel}</span>}
      </span>
    )
  }

  // Why: calm is honest only while the kept bars are recent; old ones still deserve the warning.
  // A notice (e.g. no subscription) is not a failure, so its kept bars never carry the alert.
  const earlierReading = getEarlierReadingLabel(p, t, intlLocale)
  const isStale =
    earlierReading !== null ||
    (p.status === 'error' &&
      !isUsageStatusNotice(p) &&
      (!calm || calmClock - p.updatedAt > CALM_STALE_USAGE_MAX_AGE_MS))
  const showBalance =
    isExtraUsageActive(p) || (sections.length > 0 && isSpendWithoutLimit(p.extraUsage))
  const showGroupedPools =
    mode === 'verbose' && groupedBuckets.length > 0 && groupedBuckets.length === sections.length
  const sectionPoolLabels =
    !template && !showGroupedPools && mode !== 'compact' && p.buckets?.length
      ? createPoolGroupLabelIndex(p.buckets)
      : undefined

  const balanceLabel = sections.length === 0 ? formatBalanceOnlyLabel(p, t) : ''

  // Why the form, not barMode: a narrow Detailed chip is a bare percent too, so it needs the name.
  const compactTitle =
    mode === 'compact' && (tightest || balanceLabel) && !measuring
      ? [formatUsageChipTitle(p, sections[0], display, t), earlierReading, hostLabel]
          .filter(Boolean)
          .join('\n')
      : (!measuring && earlierReading) || undefined

  return (
    <span className={chipClass} title={compactTitle}>
      <ProviderIcon provider={provider} size={12} />
      {ringUnit ? <StackedUsageRing unit={ringUnit} display={display} /> : null}
      {!template && !showStacked && mode === 'verbose' && tightest && !compact ? (
        <MiniBar usedPct={clampUsedPercent(tightest.window.usedPercent)} display={display} />
      ) : null}
      {showStacked ? (
        <StackedUsageUnits units={stackedUnits} display={display} now={activeNow} />
      ) : template ? (
        <CustomUsageText template={template} limits={p} display={display} now={activeNow} />
      ) : showGroupedPools ? (
        <GroupedPoolUsage
          visibleBuckets={groupedBuckets}
          allBuckets={p.buckets ?? []}
          display={display}
          now={activeNow}
        />
      ) : balanceLabel ? (
        <span className={compactBar ? 'tabular-nums text-foreground' : 'tabular-nums'}>
          {balanceLabel}
        </span>
      ) : (
        sections.map((section, index) => (
          <React.Fragment key={section.key}>
            {index > 0 ? <span className="text-muted-foreground">·</span> : null}
            <WindowLabel
              w={section.window}
              label={
                mode === 'compact'
                  ? section.label
                  : formatStatusBarSectionLabel(p, section, activeNow, t, sectionPoolLabels)
              }
              display={display}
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

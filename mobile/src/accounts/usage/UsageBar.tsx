import type { MobilePalette } from '../../theme/mobile-theme'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { cn, View } from '../../ui/primitives'

import {
  clampUsedPercent,
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../src/shared/agent-usage/display/usage-percentage-display'
import { useUsagePercentageDisplay } from './usage-percentage-display-preference'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

type UsageBand = 'none' | 'low' | 'mid' | 'high'

function usageBarBand(usedPercent: number | null, unavailable: boolean): UsageBand {
  // Why: round then clamp so bar width, color, and label share one value (desktop parity).
  const used = usedPercent == null ? null : clampUsedPercent(usedPercent)
  // Why: same consumption bands as desktop barColor (green <60, amber <80, red ≥80).
  if (unavailable || used == null) {
    return 'none'
  }
  return used >= 80 ? 'high' : used >= 60 ? 'mid' : 'low'
}

/** A meter's fill: the shown percent (used or left) and its consumption colour, shared by every usage meter. */
export function usageBarFill(
  usedPercent: number | null,
  unavailable: boolean,
  display: UsagePercentageDisplay,
  colors: MobilePalette
): { shown: number | null; color: string } {
  const band = usageBarBand(usedPercent, unavailable)
  const color = {
    none: colors.textMuted,
    high: colors.statusRed,
    mid: colors.statusAmber,
    low: colors.statusGreen
  }[band]
  // Colour follows consumption either way, so a nearly empty remainder stays red (desktop parity).
  return {
    shown: usedPercent == null ? null : getDisplayedUsagePercentage(usedPercent, display),
    color
  }
}

/** "34%" when counting used, "66% left" when counting what remains, so a bare number stays unambiguous. */
export function formatUsageBarValue(
  shown: number | null,
  display: UsagePercentageDisplay,
  t: Translate
): string {
  if (shown == null) {
    return '—'
  }
  return display === 'remaining'
    ? t('accounts.usage.percentLeft', '{{value}}% left', { value: shown })
    : `${shown}%`
}

const FILL_CLASS: Record<UsageBand, string> = {
  none: 'bg-muted-foreground',
  low: 'bg-success',
  mid: 'bg-warning',
  high: 'bg-danger'
}

// Match desktop/harness consumption meters: fresh empty/green, depleted full/red. Paper's 4 pt
// progress track (fill, radius full); the fill takes the consumption status colour.
export function UsageBar({
  label,
  usedPercent,
  unavailable,
  loading,
  resetText,
  wideLabel = false,
  className
}: {
  label: string
  usedPercent: number | null
  unavailable: boolean
  loading?: boolean
  resetText?: string | null
  /** For long pool names: the label sits on its own line above the track. */
  wideLabel?: boolean
  className?: string
}) {
  const t = useMobileTranslation()
  const display = useUsagePercentageDisplay()
  const shown = usedPercent == null ? null : getDisplayedUsagePercentage(usedPercent, display)
  const band = usageBarBand(usedPercent, unavailable)
  return (
    <View className={cn(wideLabel ? 'gap-0.5' : 'flex-row items-start gap-1', className)}>
      <Text variant="caption" tone="muted" numberOfLines={1} className="min-w-[22px]">
        {label}
      </Text>
      <View className={cn('gap-0.5', !wideLabel && 'flex-1')}>
        <View className="flex-row items-center gap-1">
          <View className="h-1 flex-1 overflow-hidden rounded-full bg-fill">
            <View
              className={cn('h-1 rounded-full', FILL_CLASS[band])}
              style={{ width: `${shown ?? 0}%` }}
            />
          </View>
          {loading ? (
            <View className="w-9 items-end">
              <Spinner />
            </View>
          ) : (
            <Text variant="caption" tone="muted" className="min-w-9 text-right tabular-nums">
              {formatUsageBarValue(unavailable ? null : shown, display, t)}
            </Text>
          )}
        </View>
        {resetText ? (
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {resetText}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

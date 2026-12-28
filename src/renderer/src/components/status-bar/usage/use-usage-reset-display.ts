import {
  normalizeUsageResetDisplay,
  type UsageResetDisplay
} from '#shared/agent-usage/display/usage-reset-display'
import { useIntlLocale } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { formatShortReset, type FormatPendingReset } from './usage-reset-caption'

export function useUsageResetDisplay(): UsageResetDisplay {
  return normalizeUsageResetDisplay(useAppStoreKey('usageResetDisplay'))
}

/** Writes a chip's pending reset by date; undefined keeps the countdown. */
export function useChipResetFormatter(): FormatPendingReset | undefined {
  const display = useUsageResetDisplay()
  const intlLocale = useIntlLocale()
  return display === 'dateTime'
    ? (resetsAt, now) => formatShortReset(resetsAt, now, intlLocale, display)
    : undefined
}

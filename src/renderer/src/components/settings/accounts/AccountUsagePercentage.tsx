import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeUsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { formatUsagePercentageLabel } from '../../status-bar/usage/usage-percentage-label'

/** A badge's bare used percentage, or "N% left" when the person chose Left. */
export function AccountUsagePercentage({
  usedPercent
}: {
  usedPercent: number
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  return (
    <span className="tabular-nums">
      {display === 'used'
        ? `${Math.round(usedPercent)}%`
        : formatUsagePercentageLabel(usedPercent, display, t)}
    </span>
  )
}

import { ProviderBalanceRows } from './usage/ProviderBalanceRows'
import { UsageBar } from './usage/UsageBar'
import { getUsageBarState, getWindowResetLabel } from './usage/usage-selectors'
import { resolveUsageWindowRows } from './usage/usage-window-rows'
import type { ProviderRateLimits } from './accounts-snapshot'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { View } from '../ui/primitives'

/** One bar per usage window desktop shows for this provider. */
export function ProviderUsageWindows({
  limits,
  now,
  isFetching,
  showEmptyWindows = false
}: {
  limits: ProviderRateLimits | null
  now: number
  isFetching?: boolean
  /** Account rows keep empty session/weekly bars so a not-yet-read account still shows its windows. */
  showEmptyWindows?: boolean
}) {
  const t = useMobileTranslation()
  const rows = resolveUsageWindowRows(limits, t, { showEmptyWindows })
  if (rows.length === 0 && limits?.prepaidBalance) {
    return <ProviderBalanceRows balance={limits.prepaidBalance} />
  }
  // Two windows share a line; a third wraps to its own.
  return (
    <View className="mt-1 flex-row flex-wrap gap-x-3 gap-y-2">
      {rows.map((row) => {
        const bar = getUsageBarState(limits, row.window, isFetching)
        return (
          <UsageBar
            key={row.key}
            label={row.label}
            usedPercent={bar.usedPercent}
            unavailable={bar.unavailable}
            loading={bar.loading}
            resetText={getWindowResetLabel(row.window, now)}
            wideLabel={row.wide}
            className={row.wide ? 'basis-full' : 'grow basis-[40%]'}
          />
        )
      })}
    </View>
  )
}

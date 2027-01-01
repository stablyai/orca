import { createContext, useContext } from 'react'
import { View } from 'react-native'
import { ProviderBalanceRows } from './usage/ProviderBalanceRows'
import { UsageBar } from './usage/UsageBar'
import { getUsageBarState, getWindowResetLabel } from './usage/usage-selectors'
import { resolveUsageWindowRows } from './usage/usage-window-rows'
import type { ProviderRateLimits } from './accounts-snapshot'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

/** True while the numbers are an earlier reading, e.g. offline: bars lose their colour and nothing spins. */
export const EarlierUsageContext = createContext(false)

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
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const earlier = useContext(EarlierUsageContext)
  const rows = resolveUsageWindowRows(limits && usageAfterReset(limits, now), t, {
    showEmptyWindows
  })
  if (rows.length === 0 && limits?.prepaidBalance) {
    return <ProviderBalanceRows balance={limits.prepaidBalance} />
  }
  return (
    <View style={styles.windows}>
      {rows.map((row) => {
        const bar = getUsageBarState(limits, row.window, earlier ? false : isFetching)
        return (
          <UsageBar
            provider={limits?.provider}
            key={row.key}
            label={row.label}
            usedPercent={bar.usedPercent}
            unavailable={bar.unavailable}
            loading={bar.loading}
            earlier={earlier}
            resetText={getWindowResetLabel(row.window, now, t)}
            wideLabel={row.wide}
            style={row.wide ? styles.wideWindow : styles.window}
          />
        )
      })}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  windows: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.md,
    rowGap: spacing.sm,
    marginTop: spacing.xs
  },
  // Two windows share a line; a third wraps to its own.
  window: {
    flexBasis: '40%',
    flexGrow: 1
  },
  wideWindow: {
    flexBasis: '100%'
  }
}))

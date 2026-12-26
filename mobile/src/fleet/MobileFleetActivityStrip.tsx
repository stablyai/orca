import { View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

/** Busy minutes per hour; an hour in which a job failed shows a red bar, at least a sliver high. */
export function MobileActivityStrip({
  hourly,
  failedHourly
}: {
  hourly: number[]
  failedHourly: boolean[]
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const peak = Math.max(60, ...hourly)
  const bars = hourly.map((minutes, hour) => ({
    id: `hour-${hour}`,
    minutes,
    failed: failedHourly[hour] === true
  }))
  return (
    <View
      style={styles.strip}
      accessible
      accessibilityLabel={t('fleet.history.strip', 'Busy time per hour over the last 24 hours')}
    >
      {bars.map(({ id, minutes, failed }) => (
        <View key={id} style={styles.track}>
          {minutes > 0 || failed ? (
            <View
              style={[
                styles.bar,
                failed ? styles.failedBar : null,
                { height: `${Math.max(12, (minutes / peak) * 100)}%` }
              ]}
            />
          ) : null}
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  strip: {
    flexDirection: 'row' as const,
    alignItems: 'flex-end' as const,
    gap: 1,
    height: 16,
    marginTop: spacing.xs
  },
  track: {
    flex: 1,
    height: '100%' as const,
    justifyContent: 'flex-end' as const,
    backgroundColor: colors.translucentFill,
    borderRadius: 1
  },
  bar: { width: '100%' as const, backgroundColor: colors.textSecondary, borderRadius: 1 },
  failedBar: { backgroundColor: colors.statusRed }
}))

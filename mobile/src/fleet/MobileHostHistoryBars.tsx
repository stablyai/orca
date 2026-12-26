import { Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { FleetHistory } from '../../../src/shared/orchestration/fleet-dashboard/fleet-history-contract'
import {
  fleetHistorySummary,
  fleetHistoryWorkIn
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-history-summary'
import { fleetAge } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { MobileActivityStrip } from './MobileFleetActivityStrip'

/** A host row's History: the desktop's busy-per-hour strip over the last day, then the jobs and
 *  failures that ended in it and when the last one did. */
export function MobileHostHistoryBars({
  history,
  environmentId
}: {
  history: FleetHistory
  environmentId: string
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const nowMs = Date.parse(history.at)
  const work = fleetHistoryWorkIn(history, { kind: 'host', environmentId })
  const summary = fleetHistorySummary(work, nowMs)
  const label = t('fleet.history.title', 'History')
  const line =
    summary.lastEndedMs === null
      ? t('fleet.history.noWorkers', 'No workers yet')
      : [
          t('fleet.history.jobs', '{{count}} jobs', { count: summary.stripJobs }),
          summary.stripFailures > 0
            ? t('fleet.history.failedCount', '{{n}} failed', { n: summary.stripFailures })
            : null,
          t('fleet.history.lastEnded', 'last {{age}}', {
            age: fleetAge(t, new Date(summary.lastEndedMs).toISOString(), nowMs)
          })
        ]
          .filter((part): part is string => part !== null)
          .join(' · ')
  return (
    <View style={styles.row} accessible accessibilityLabel={`${label}, ${line}`}>
      <Text style={styles.label}>{label}</Text>
      <MobileActivityStrip hourly={summary.hourly} failedHourly={summary.failedHourly} />
      <Text style={styles.detail} numberOfLines={2}>
        {line}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { marginTop: spacing.xs },
  label: { ...type.meta, color: colors.textSecondary },
  detail: { ...type.meta, color: colors.textMuted, marginTop: spacing.xxs }
}))

import { Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobilePalette } from '../theme/mobile-theme'
import {
  hostMetricTone,
  type HostMetric,
  type HostMetricId,
  type HostMetricTone
} from './host-resource-metrics'

/** Each metric keeps its own colour; past 80% and 95% its bar turns warning, then danger. */
export function hostMetricColor(
  colors: MobilePalette,
  id: HostMetricId,
  tone: HostMetricTone = 'normal'
): string {
  if (tone === 'danger') {
    return colors.statusRed
  }
  if (tone === 'warning') {
    return colors.statusAmber
  }
  switch (id) {
    case 'cpu':
      return colors.accentBlue
    case 'memory':
      return colors.statusPurple
    case 'disk':
      return colors.agentDone
    case 'slots':
      return colors.textSecondary
  }
}

export function useHostMetricLabels(): Record<HostMetricId, string> {
  const t = useMobileTranslation()
  return {
    cpu: t('fleet.resources.metric.cpu', 'CPU'),
    memory: t('fleet.resources.metric.memory', 'Memory'),
    disk: t('fleet.resources.metric.disk', 'Disk'),
    slots: t('fleet.resources.metric.slots', 'Worker slots')
  }
}

export function formatPercent(percent: number | null): string {
  return percent === null ? '—' : `${Math.round(percent)}%`
}

/** One labeled bar per metric: the percentage on the right, the detail line under the bar.
 *  `compact` tightens it for a list row beside a status; its detail wraps rather than cut. */
export function MobileHostMetricBars({
  metrics,
  compact = false
}: {
  metrics: readonly HostMetric[]
  compact?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const labels = useHostMetricLabels()
  return (
    <View style={[styles.list, compact && styles.listCompact]}>
      {metrics.map((metric) => {
        const tone = hostMetricTone(metric.percent)
        const width = `${Math.min(100, Math.max(0, metric.percent ?? 0))}%` as const
        return (
          <View
            key={metric.id}
            accessible
            accessibilityLabel={`${labels[metric.id]}, ${formatPercent(metric.percent)}, ${metric.detail}`}
          >
            <View style={styles.head}>
              <Text style={styles.label}>{labels[metric.id]}</Text>
              <Text
                style={[
                  styles.percent,
                  tone !== 'normal' && { color: hostMetricColor(colors, metric.id, tone) }
                ]}
              >
                {formatPercent(metric.percent)}
              </Text>
            </View>
            <View style={styles.track}>
              <View
                style={[
                  styles.fill,
                  { width, backgroundColor: hostMetricColor(colors, metric.id, tone) }
                ]}
              />
            </View>
            <Text style={styles.detail} numberOfLines={compact ? 2 : 1}>
              {metric.detail}
            </Text>
          </View>
        )
      })}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  list: { gap: spacing.sm, marginTop: spacing.xs },
  listCompact: { gap: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  label: { ...type.meta, color: colors.textSecondary },
  percent: { ...type.meta, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  track: {
    height: 4,
    borderRadius: 2,
    marginTop: 3,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: { height: 4, borderRadius: 2 },
  detail: { ...type.meta, color: colors.textMuted, marginTop: 2, fontVariant: ['tabular-nums'] }
}))

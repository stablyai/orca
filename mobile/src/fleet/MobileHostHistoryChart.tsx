import { useState } from 'react'
import { Text, View } from 'react-native'
import Svg, { Line, Path } from 'react-native-svg'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

const HEIGHT = 72

/** A value at a time; null where the host did not report it. */
export type HostHistoryPoint = { atMs: number; value: number | null }

/** Line and area paths over [startMs, endMs] × [0, max]; a gap in the samples breaks the line. */
export function historyPaths(
  points: readonly HostHistoryPoint[],
  range: {
    startMs: number
    endMs: number
    max: number
    width: number
    height: number
    gapMs: number
  }
): { line: string; area: string } {
  const span = Math.max(1, range.endMs - range.startMs)
  const x = (atMs: number) => ((atMs - range.startMs) / span) * range.width
  const max = range.max > 0 ? range.max : 1
  const y = (value: number) => range.height - (Math.min(value, max) / max) * range.height
  const runs: { x: number; y: number }[][] = []
  let run: { x: number; y: number }[] = []
  let lastMs: number | null = null
  for (const point of points) {
    if (point.value === null || (lastMs !== null && point.atMs - lastMs > range.gapMs)) {
      if (run.length > 0) {
        runs.push(run)
      }
      run = []
    }
    if (point.value !== null) {
      run.push({ x: x(point.atMs), y: y(point.value) })
    }
    lastMs = point.atMs
  }
  if (run.length > 0) {
    runs.push(run)
  }
  const fmt = (n: number) => n.toFixed(1)
  return {
    line: runs
      // A lone sample still shows, as a dot-sized stroke.
      .map((r) =>
        r.length === 1
          ? `M${fmt(r[0].x)},${fmt(r[0].y)}h0.1`
          : r.map((p, i) => `${i === 0 ? 'M' : 'L'}${fmt(p.x)},${fmt(p.y)}`).join('')
      )
      .join(''),
    area: runs
      .filter((r) => r.length > 1)
      .map(
        (r) =>
          `M${fmt(r[0].x)},${range.height}` +
          r.map((p) => `L${fmt(p.x)},${fmt(p.y)}`).join('') +
          `L${fmt(r[r.length - 1].x)},${range.height}Z`
      )
      .join('')
  }
}

/** One metric's last hour: an area under its line, a dashed line at `limit` when given. */
export function MobileHostHistoryChart(props: {
  title: string
  caption: string
  color: string
  points: readonly HostHistoryPoint[]
  startMs: number
  endMs: number
  max: number
  gapMs: number
  /** e.g. the cores line on the load chart. */
  limit?: number
  /** The axis ends; the last hour by default. */
  axis?: readonly [string, string]
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [width, setWidth] = useState(0)
  const paths =
    width > 0
      ? historyPaths(props.points, {
          startMs: props.startMs,
          endMs: props.endMs,
          max: props.max,
          width,
          height: HEIGHT,
          gapMs: props.gapMs
        })
      : null
  const limitY =
    props.limit !== undefined && props.limit < props.max
      ? HEIGHT - (props.limit / props.max) * HEIGHT
      : null
  return (
    <View style={styles.card} accessible accessibilityLabel={`${props.title}, ${props.caption}`}>
      <View style={styles.head}>
        <Text style={styles.title}>{props.title}</Text>
        <Text style={styles.caption} numberOfLines={1}>
          {props.caption}
        </Text>
      </View>
      <View style={styles.plot} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {paths ? (
          <Svg width={width} height={HEIGHT}>
            <Line x1={0} y1={HEIGHT} x2={width} y2={HEIGHT} stroke={colors.borderSubtle} />
            {limitY !== null ? (
              <Line
                x1={0}
                y1={limitY}
                x2={width}
                y2={limitY}
                stroke={colors.textMuted}
                strokeDasharray="3 3"
              />
            ) : null}
            <Path d={paths.area} fill={props.color} fillOpacity={0.15} />
            <Path d={paths.line} stroke={props.color} strokeWidth={1.5} fill="none" />
          </Svg>
        ) : null}
      </View>
      <View style={styles.axis}>
        <Text style={styles.axisText}>
          {props.axis?.[0] ?? t('fleet.resources.chart.hourAgo', '1 h ago')}
        </Text>
        <Text style={styles.axisText}>
          {props.axis?.[1] ?? t('fleet.resources.chart.now', 'now')}
        </Text>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: { gap: spacing.xs },
  head: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  title: { ...type.rowTitle, color: colors.textPrimary },
  caption: {
    ...type.meta,
    color: colors.textSecondary,
    flexShrink: 1,
    fontVariant: ['tabular-nums']
  },
  plot: { height: HEIGHT },
  axis: { flexDirection: 'row', justifyContent: 'space-between' },
  axisText: { ...type.meta, color: colors.textMuted }
}))

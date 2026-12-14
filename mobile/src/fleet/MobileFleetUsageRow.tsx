import { Pressable, Text, View } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { LIST_ROW_PADDING } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

const INDENT = 18
const CHEVRON = 14
const CPU_WIDTH = 52
const MEM_WIDTH = 68

/** Percent of one core, as desktop shows it (can pass 100 on several cores). */
export function cpuValue(cpu: number): string {
  return cpu.toFixed(cpu >= 10 ? 0 : 1)
}

function share(value: number, max: number): `${number}%` {
  return `${max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0}%`
}

/** The table's column titles; each metric's dot matches its bar. */
export function MobileFleetUsageHeader() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.header}>
      <Text style={[styles.headerText, styles.name]} numberOfLines={1}>
        {t('fleet.usage.column.name', 'Name')}
      </Text>
      <View style={[styles.headerMetric, { width: CPU_WIDTH }]}>
        <View style={[styles.dot, styles.cpuFill]} />
        <Text style={styles.headerText}>{t('fleet.usage.column.cpu', 'CPU')}</Text>
      </View>
      <View style={[styles.headerMetric, { width: MEM_WIDTH }]}>
        <View style={[styles.dot, styles.memFill]} />
        <Text style={styles.headerText}>{t('fleet.usage.column.memory', 'Mem')}</Text>
      </View>
    </View>
  )
}

type RowProps = {
  level: number
  title: string
  subtitle?: string
  cpu: number
  memory: number
  /** The heaviest row's values at this row's level, so bars compare rows on this host. */
  maxCpu: number
  maxMemory: number
  /** Undefined when the row has nothing to open. */
  expanded?: boolean
  onPress?: () => void
  mono?: boolean
  /** Shown in place of the numbers and bars when the row has no reading, e.g. "Unreachable". */
  status?: { text: string; color?: string }
  /** The workspace a person came to see, marked. */
  highlighted?: boolean
}

/** One row of the usage table: name, CPU and memory, with a bar for each under the name. */
export function MobileFleetUsageRow(props: RowProps) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const Chevron = props.expanded ? ChevronDown : ChevronRight
  const cpu = `${cpuValue(props.cpu)}%`
  const memory = formatBytes(props.memory)
  return (
    <Pressable
      disabled={!props.onPress}
      onPress={props.onPress}
      accessibilityRole={props.onPress ? 'button' : undefined}
      accessibilityState={props.expanded === undefined ? undefined : { expanded: props.expanded }}
      accessibilityLabel={[
        props.title,
        props.subtitle,
        ...(props.status
          ? [props.status.text]
          : [t('fleet.usage.cpu', 'CPU {{value}}%', { value: cpuValue(props.cpu) }), memory])
      ]
        .filter(Boolean)
        .join(', ')}
      style={({ pressed }) => [
        styles.row,
        { paddingLeft: LIST_ROW_PADDING + props.level * INDENT },
        props.highlighted && styles.highlighted,
        pressed && styles.pressed
      ]}
    >
      <View style={styles.chevron}>
        {props.expanded !== undefined ? <Chevron size={CHEVRON} color={colors.textMuted} /> : null}
      </View>
      <View style={styles.name}>
        <Text style={[styles.title, props.level === 0 && styles.titleStrong]} numberOfLines={1}>
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text style={[styles.subtitle, props.mono && styles.mono]} numberOfLines={1}>
            {props.subtitle}
          </Text>
        ) : null}
        {props.status ? null : (
          <View style={styles.bars}>
            <View style={styles.track}>
              <View
                style={[styles.fill, styles.cpuFill, { width: share(props.cpu, props.maxCpu) }]}
              />
            </View>
            <View style={styles.track}>
              <View
                style={[
                  styles.fill,
                  styles.memFill,
                  { width: share(props.memory, props.maxMemory) }
                ]}
              />
            </View>
          </View>
        )}
      </View>
      {props.status ? (
        <Text style={[styles.metric, props.status.color ? { color: props.status.color } : null]}>
          {props.status.text}
        </Text>
      ) : (
        <>
          <Text style={[styles.metric, { width: CPU_WIDTH }]} numberOfLines={1}>
            {cpu}
          </Text>
          <Text style={[styles.metric, { width: MEM_WIDTH }]} numberOfLines={1}>
            {memory}
          </Text>
        </>
      )}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingRight: LIST_ROW_PADDING,
    paddingLeft: LIST_ROW_PADDING + CHEVRON + spacing.sm
  },
  headerText: { ...type.meta, color: colors.textMuted },
  headerMetric: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.xs
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    paddingVertical: spacing.sm,
    paddingRight: LIST_ROW_PADDING
  },
  pressed: { backgroundColor: colors.translucentFill },
  highlighted: { backgroundColor: colors.choiceSelectedFill },
  chevron: { width: CHEVRON, alignItems: 'center' },
  name: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...type.rowTitle, color: colors.textPrimary },
  titleStrong: { fontWeight: '500' },
  subtitle: { ...type.meta, color: colors.textSecondary },
  mono: { fontVariant: ['tabular-nums'] },
  bars: { gap: 2, marginTop: 2 },
  track: {
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: { height: 3, borderRadius: 2 },
  cpuFill: { backgroundColor: colors.statusGreen },
  memFill: { backgroundColor: colors.accentBlue },
  metric: { ...type.meta, color: colors.textPrimary, textAlign: 'right' }
}))

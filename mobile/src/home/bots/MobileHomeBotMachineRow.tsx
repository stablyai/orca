import { ChevronDown } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import type { Translate } from '../../i18n/mobile-i18n'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** A machine's header over its bots, as the desktop's Bots list titles it. */
export function MobileHomeBotMachineRow(props: {
  title: string
  running: number
  idle: number
  folded: boolean
  t: Translate
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { title, running, idle, folded, t } = props
  const counts = t('bots.machines.counts', '{{running}} running · {{idle}} idle', { running, idle })
  return (
    <Pressable
      onPress={props.onToggle}
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={`${title}, ${counts}`}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <DisclosureChevron expanded={!folded} collapsedDeg={-90} expandedDeg={0}>
        <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
      </DisclosureChevron>
      <View style={styles.main}>
        <Text numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        <Text numberOfLines={1} style={styles.counts}>
          {counts}
        </Text>
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs
  },
  pressed: { backgroundColor: colors.translucentFill },
  main: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  title: { ...type.sectionHeader, flexShrink: 1, fontWeight: '600', color: colors.textPrimary },
  counts: { ...type.meta, color: colors.textSecondary }
}))

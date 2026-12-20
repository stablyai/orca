import { ChevronDown, Layers } from 'lucide-react-native'
import { Pressable, Text, useWindowDimensions, View } from 'react-native'
import { botsOfflineWord } from '../../bots/host-bot-listing'
import { CountBadge } from '../../components/feedback/CountBadge'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotRow } from './home-bot-rows'

/** A desktop's folder, as tall as its bots' rows; closed, it counts what waits inside. */
export function MobileHomeBotFolderRow(props: {
  name: string
  rows: readonly HomeBotRow[]
  waiting: number
  /** Its desktop, when another folder has the same name. */
  hostLabel?: string
  folded: boolean
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { fontScale } = useWindowDimensions()
  const { rows, folded, hostLabel } = props
  const count = rows.length
  const waiting = folded ? props.waiting : 0
  const unread = folded && rows.some((row) => row.unread)
  const line =
    folded && rows.every((row) => row.offline)
      ? botsOfflineWord(t)
      : rows.some((row) => row.kind === 'group')
        ? t('bots.import.folderItems', '{{count}} items', {
            count,
            defaultValue_one: '{{count}} item'
          })
        : t('bots.groups.memberCount', '{{count}} bots', {
            count,
            defaultValue_one: '{{count}} bot'
          })
  return (
    <Pressable
      onPress={props.onToggle}
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={[
        props.name,
        hostLabel,
        line,
        waiting > 0 &&
          t('bots.panel.needYou', '{{count}} need you', {
            count: waiting,
            defaultValue_one: '{{count}} needs you'
          }),
        unread && t('bots.chats.unread', 'Unread')
      ]
        .filter(Boolean)
        .join(', ')}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.tile}>
        <Layers size={16} color={colors.textMuted} />
      </View>
      <View style={styles.main}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} style={[styles.title, unread && styles.unread]}>
            {props.name}
          </Text>
          <CountBadge count={waiting} />
        </View>
        {hostLabel ? (
          // Reversed and wrapping, so the size drops to a clipped line before the computer's name shortens.
          <View style={[styles.place, { height: type.rowSubtitle.lineHeight * fontScale }]}>
            <Text numberOfLines={1} style={styles.host}>
              {hostLabel}
            </Text>
            <Text style={styles.line}>{`${line} ·`}</Text>
          </View>
        ) : (
          <Text numberOfLines={1} style={styles.line}>
            {line}
          </Text>
        )}
      </View>
      <DisclosureChevron expanded={!folded} collapsedDeg={-90} expandedDeg={0}>
        <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
      </DisclosureChevron>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  pressed: { backgroundColor: colors.translucentFill },
  tile: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: `${colors.textPrimary}0f`
  },
  main: { flex: 1, minWidth: 0, gap: spacing.xxs },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { ...type.rowTitle, flexShrink: 1, fontWeight: '500', color: colors.textPrimary },
  unread: { fontWeight: '600' },
  place: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    columnGap: spacing.xs,
    overflow: 'hidden'
  },
  host: { ...type.rowSubtitle, maxWidth: '100%', color: colors.textSecondary },
  line: { ...type.rowSubtitle, color: colors.textSecondary }
}))

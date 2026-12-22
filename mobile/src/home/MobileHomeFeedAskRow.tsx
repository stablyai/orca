import { memo, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { LIST_LEADING_SLOT } from '../components/list/ListRow'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

/**
 * One Needs you line: who asks on the left (a bot's face or an agent's mark), its main words (a bot's
 * ask, or a chat's workspace), a muted note after them (how many more, or the chat's ask), and its age. Every line here waits on you, so no state icon.
 */
export const MobileHomeFeedAskRow = memo(function MobileHomeFeedAskRow(props: {
  leading: ReactNode
  text: string
  note?: string
  age: string | null
  accessibilityLabel: string
  onPress: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.lane}>{props.leading}</View>
      {/* The ask gives way first, so its note (where, or how many more) stays readable. */}
      <View style={styles.line}>
        <Text style={styles.text} numberOfLines={1}>
          {props.text}
        </Text>
        {props.note ? (
          <Text style={styles.note} numberOfLines={1}>
            {props.note}
          </Text>
        ) : null}
      </View>
      {props.age ? <Text style={styles.age}>{props.age}</Text> : null}
    </Pressable>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 46,
    paddingLeft: spacing.lg,
    paddingRight: spacing.lg,
    backgroundColor: colors.groupedPage
  },
  pressed: { backgroundColor: colors.translucentFill },
  lane: { width: LIST_LEADING_SLOT, alignItems: 'center', justifyContent: 'center' },
  line: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  text: { ...type.rowTitle, flexShrink: 1, minWidth: 0, color: colors.textPrimary },
  note: { ...type.rowSubtitle, flexShrink: 0, maxWidth: '50%', color: colors.textMuted },
  age: { ...type.meta, flexShrink: 0, color: colors.textMuted }
}))

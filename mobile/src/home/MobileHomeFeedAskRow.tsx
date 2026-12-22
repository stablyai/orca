import { memo, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { homeListStylesSheet } from './home-list-styles'

/**
 * One Needs you row, on the Working rows' two lines: who asks (a bot, or a chat's workspace) with its
 * face or agent mark on the left, then what it asks, how many more it has, and its age. Every row
 * here waits on you, so none carries a state icon.
 */
export const MobileHomeFeedAskRow = memo(function MobileHomeFeedAskRow(props: {
  leading: ReactNode
  title: string
  ask: string
  /** Its asks behind this one. */
  more: number
  age: string
  onPress: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const list = useThemedStyles(homeListStylesSheet)
  const more = props.more > 0 ? `+${props.more}` : null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[props.title, props.ask, more, props.age].filter(Boolean).join(', ')}
      onPress={props.onPress}
      style={({ pressed }) => [list.row, pressed && list.rowPressed]}
    >
      <View style={list.status}>{props.leading}</View>
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>
          {props.title}
        </Text>
        <View style={styles.askLine}>
          <Text style={styles.ask} numberOfLines={1}>
            {props.ask}
          </Text>
          {more ? <Text style={styles.more}>{more}</Text> : null}
          <Text style={styles.age}>{props.age}</Text>
        </View>
      </View>
    </Pressable>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  text: {
    flex: 1,
    minWidth: 0,
    paddingTop: 9,
    paddingBottom: 11,
    paddingRight: spacing.lg,
    gap: 1
  },
  title: { ...type.rowTitle, fontWeight: '500', color: colors.textPrimary },
  askLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  ask: { ...type.rowSubtitle, flexShrink: 1, maxWidth: '80%', color: colors.textMuted },
  more: { ...type.rowSubtitle, flexShrink: 0, color: colors.textMuted },
  age: { ...type.meta, flexShrink: 0, marginLeft: 'auto', color: colors.textMuted }
}))

import { memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { MobileBotFaceStack } from '../../bots/MobileBotFaceStack'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { homeListStylesSheet } from '../home-list-styles'
import type { HomeBotRow } from './home-bot-row-views'

/**
 * Something a bot waits on you for outside its chat (an item's question, someone asking to use it), in
 * Needs you's row shape: the waiting mark, what it's about, the ask, the bot's face and the age.
 */
export const MobileHomeBotAskRow = memo(function MobileHomeBotAskRow(props: {
  row: HomeBotRow
  title: string
  line: string
  age: string | null
  onPress: () => void
}) {
  const colors = useMobileColors()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const { row } = props
  const face =
    row.kind === 'group' ? (
      <MobileBotFaceStack faces={row.faces} slot={16} ringColor={colors.groupedPage} />
    ) : (
      <MobileBotAvatar
        avatar={row.kind === 'bot' ? mobileBotAvatarSource(row.bot, row.computerKey) : row.avatar}
        size={16}
        circular
      />
    )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[props.title, props.line, row.title, props.age]
        .filter(Boolean)
        .join(', ')}
      onPress={props.onPress}
      style={({ pressed }) => [homeListStyles.row, styles.row, pressed && styles.pressed]}
    >
      <View style={homeListStyles.status}>
        <AgentSpinner status="permission" />
      </View>
      <View style={styles.text}>
        <View style={styles.titleLine}>
          <Text style={styles.title} numberOfLines={1}>
            {props.title}
          </Text>
          {face}
        </View>
        <View style={styles.whereLine}>
          <Text style={styles.where} numberOfLines={1}>
            {props.line}
          </Text>
          {props.age ? <Text style={styles.age}>{props.age}</Text> : null}
        </View>
      </View>
    </Pressable>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  row: { backgroundColor: colors.groupedPage },
  pressed: { backgroundColor: colors.translucentFill },
  text: {
    flex: 1,
    minWidth: 0,
    paddingTop: 9,
    paddingBottom: 11,
    paddingRight: spacing.lg,
    gap: 1
  },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 21 },
  title: { ...type.rowTitle, flex: 1, minWidth: 0, fontWeight: '500', color: colors.textPrimary },
  whereLine: { flexDirection: 'row', alignItems: 'baseline', minWidth: 0 },
  where: {
    ...type.rowSubtitle,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '70%',
    color: colors.textMuted
  },
  age: {
    ...type.meta,
    marginLeft: 'auto',
    paddingLeft: spacing.sm,
    flexShrink: 0,
    color: colors.textMuted
  }
}))

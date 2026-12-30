import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { Translate } from '../../i18n/mobile-i18n'

export const needsYouLabel = (count: number, t: Translate): string =>
  count === 1
    ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count })
    : t('agents.sections.needYouCount_other', '{{count}} need you', { count })

/** How many wait on the owner, in the time's place, as desktop's Bots rows say it. */
export function HomeBotNeedsYouBadge({ count }: { count: number }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.badge}>
      <Text style={styles.text} numberOfLines={1}>
        {count > 999 ? '999+' : count}
      </Text>
    </View>
  )
}

/** The badge as its own target: it opens what waits, where the row opens the bot. */
export function HomeBotNeedsYouButton(props: {
  name: string
  count: number
  /** The row's own padding, which the target reaches over. */
  edge: number
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.name}, ${needsYouLabel(props.count, t)}`}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        { paddingRight: props.edge },
        pressed && styles.pressed
      ]}
    >
      <HomeBotNeedsYouBadge count={props.count} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  badge: {
    minWidth: 26,
    height: 22,
    paddingHorizontal: spacing.sm,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.agentQuestionTint
  },
  text: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '600',
    color: colors.agentQuestionText,
    fontVariant: ['tabular-nums']
  },
  button: {
    minWidth: 44,
    paddingLeft: spacing.sm,
    alignItems: 'flex-end',
    justifyContent: 'center'
  },
  pressed: { opacity: feedback.pressedOpacity }
}))

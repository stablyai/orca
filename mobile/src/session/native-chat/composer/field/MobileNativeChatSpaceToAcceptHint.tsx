import { Text, View } from 'react-native'
import { MESSAGE_PADDING_HORIZONTAL } from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

export function MobileNativeChatSpaceToAcceptHint({
  top,
  fits,
  onMeasureHeight
}: {
  top: number
  fits: boolean
  onMeasureHeight: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      aria-hidden
      pointerEvents="none"
      style={[styles.slot, { top }, !fits && styles.hidden]}
      onLayout={(event) => onMeasureHeight(Math.ceil(event.nativeEvent.layout.height))}
    >
      <View style={styles.hint} testID="native-chat-prompt-suggestion-space-hint">
        <Text numberOfLines={1} style={styles.text}>
          {t('chat.composer.spaceToAcceptSuggestion', 'Space to accept')}
        </Text>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  slot: {
    position: 'absolute',
    left: MESSAGE_PADDING_HORIZONTAL,
    right: MESSAGE_PADDING_HORIZONTAL,
    paddingTop: spacing.xxs,
    paddingBottom: spacing.xs,
    alignItems: 'flex-start'
  },
  hidden: {
    opacity: 0
  },
  hint: {
    maxWidth: '100%',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.composerControl
  },
  text: {
    ...type.meta,
    color: colors.textMuted
  }
}))

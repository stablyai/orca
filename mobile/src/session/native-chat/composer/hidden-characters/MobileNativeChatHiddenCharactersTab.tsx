import { Pressable, Text, View } from 'react-native'
import { EyeOff, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { paddedIconButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import {
  hiddenCharacterRemovalNotice,
  type HiddenCharacterRemoval
} from '../../../../../../src/shared/text/prompt-hidden-characters'

/** Says what hidden characters left the text added to this draft, on the composer's top edge like the quote tab. */
export function MobileNativeChatHiddenCharactersTab({
  removal,
  dismiss
}: {
  removal: HiddenCharacterRemoval | null
  dismiss: () => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  if (!removal) {
    return null
  }
  return (
    <View
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
      testID="hidden-characters-tab"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.line}>
        <EyeOff size={14} color={colors.textMuted} strokeWidth={2} />
        <Text style={styles.text}>{hiddenCharacterRemovalNotice(removal, t)}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
          onPress={dismiss}
          style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
        >
          <X size={16} color={colors.textMuted} />
        </Pressable>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    paddingVertical: spacing.xs
  },
  text: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: typography.metaSize
  }
}))

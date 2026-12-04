import { useContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Lightbulb, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import { MobileNativeChatPromptSuggestionContext } from './mobile-native-chat-prompt-suggestion-context'
import { useMobileNativeChatPromptSuggestionOffer } from './use-mobile-native-chat-prompt-suggestion-offer'

/** The agent's suggested next prompt on the composer's top edge, like the quote tab; a tap only fills the draft. */
export function MobileNativeChatPromptSuggestionTab(
  props: Omit<Parameters<typeof useMobileNativeChatPromptSuggestionOffer>[0], 'suggestion'>
): React.JSX.Element | null {
  const colors = useMobileColors()
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const suggestion = useContext(MobileNativeChatPromptSuggestionContext)
  const { offered, accept, dismiss } = useMobileNativeChatPromptSuggestionOffer({
    ...props,
    suggestion
  })
  if (!offered) {
    return null
  }
  const { text } = offered
  return (
    // One bar per suggestion: a press begun on another one ends with its bar, never on this one.
    <View
      key={`${offered.scope}\0${offered.id}`}
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
      testID="prompt-suggestion-tab"
    >
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.promptSuggestion.use', 'Suggested prompt: {{text}}', {
            text
          })}
          accessibilityHint={t(
            'chat.promptSuggestion.useHint',
            'Puts it in your message to edit; nothing is sent'
          )}
          style={({ pressed }) => [styles.line, pressed && queuedMessageStyles.pressed]}
          onPress={() => accept(offered)}
          testID="prompt-suggestion-use"
        >
          <Lightbulb size={14} color={colors.textMuted} strokeWidth={2} />
          <Text style={styles.text} numberOfLines={2} ellipsizeMode="tail">
            {text}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.promptSuggestion.dismiss', 'Dismiss suggested prompt')}
          style={({ pressed }) => [styles.dismiss, pressed && queuedMessageStyles.pressed]}
          onPress={() => dismiss(offered)}
          testID="prompt-suggestion-dismiss"
        >
          <X size={16} color={colors.textMuted} strokeWidth={2} />
        </Pressable>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'stretch'
  },
  line: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingVertical: spacing.xs
  },
  text: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  dismiss: {
    width: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))

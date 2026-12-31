import { useSyncExternalStore } from 'react'
import {
  chatSaveFailed,
  subscribeChatSaveFailures
} from '../composer/drafts/mobile-native-chat-recovery-row'
import { flushMobileNativeChatDraftSave } from '../composer/drafts/mobile-native-chat-draft-persistence'
import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { pressedStyle } from '../../../theme/mobile-theme'
import { paddedIconButton } from '../../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { chatMetaType } from '../transcript/messages/mobile-native-chat-message-styles'
import { stylesSheet } from '../mobile-native-chat-view-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../theme/themed-styles'

export function MobileNativeChatSendErrorBanner({
  draftKey = null,
  message,
  onDismiss
}: {
  draftKey?: string | null
  message?: string | null
  /** Present for an error that stays until dismissed, such as a failed Continue. */
  onDismiss?: () => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const unsaved = useSyncExternalStore(subscribeChatSaveFailures, () => chatSaveFailed(draftKey))
  if (!message && !unsaved) {
    return null
  }
  return (
    // This banner is the only channel for a send failure — announce it.
    <View style={styles.sendError} accessibilityRole="alert" accessibilityLiveRegion="assertive">
      {unsaved && draftKey ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void flushMobileNativeChatDraftSave(draftKey)}
          style={({ pressed }) => [styles.sendErrorRow, pressed && pressedStyle]}
        >
          <Text style={[styles.sendErrorText, chatMetaType(fontScale)]}>
            {t(
              'chat.annotations.saveFailed',
              'Some chat changes could not be saved. Keep this chat open and tap to retry saving.'
            )}
          </Text>
        </Pressable>
      ) : null}
      {message ? (
        <View style={styles.sendErrorRow}>
          <Text style={[styles.sendErrorText, chatMetaType(fontScale)]}>{message}</Text>
          {onDismiss ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
              onPress={onDismiss}
              style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
            >
              <X size={16} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

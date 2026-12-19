import type { RefObject } from 'react'
import { Pressable, Text, View, type TextInputInstance } from 'react-native'
import { EyeOff, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { paddedIconButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import { MobileNativeChatQuoteTab, quoteTabStylesSheet } from '../quotes/MobileNativeChatQuoteTab'
import { MobileNativeChatAnnotationsTab } from '../annotations/MobileNativeChatAnnotationsTab'
import type { MobileNativeChatAnnotationSelection } from '../annotations/mobile-native-chat-annotations'
import type { MobileNativeChatHiddenCharacters } from './use-mobile-native-chat-hidden-characters'
import { hiddenCharacterRemovalNotice } from '../../../../../../src/shared/text/prompt-hidden-characters'

/** The composer's top-edge tabs about text added from outside: the selected-reply quote offer and
 *  what hidden characters left the draft. */
export function MobileNativeChatEdgeTabs({
  value,
  onChangeText,
  fieldRef,
  hidden,
  editSession,
  annotations
}: {
  value: string
  onChangeText: (text: string) => void
  fieldRef: RefObject<TextInputInstance | null>
  hidden: MobileNativeChatHiddenCharacters
  /** A queued message being edited offers no quote. */
  editSession?: object
  annotations?: {
    count: number
    canSend: boolean
    onComment?: (selection: MobileNativeChatAnnotationSelection) => void
    onOpenReview: () => void
    onSendAll: () => void
  }
}): React.JSX.Element {
  const colors = useMobileColors()
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(quoteTabStylesSheet)
  const t = useMobileTranslation()
  return (
    <>
      {editSession ? null : (
        <MobileNativeChatQuoteTab
          value={value}
          fieldRef={fieldRef}
          onChangeText={(next) => onChangeText(hidden.stripEdit(value, next))}
          onComment={annotations?.onComment}
        />
      )}
      {!editSession && annotations && annotations.count > 0 ? (
        <MobileNativeChatAnnotationsTab
          count={annotations.count}
          canSend={annotations.canSend}
          onOpenReview={annotations.onOpenReview}
          onSendAll={annotations.onSendAll}
        />
      ) : null}
      {hidden.removal ? (
        <View
          style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
          testID="hidden-characters-tab"
          accessibilityLiveRegion="polite"
        >
          <View style={styles.line}>
            <EyeOff size={14} color={colors.textMuted} strokeWidth={2} />
            <Text style={styles.text}>{hiddenCharacterRemovalNotice(hidden.removal, t)}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
              onPress={hidden.dismiss}
              style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
            >
              <X size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        </View>
      ) : null}
    </>
  )
}

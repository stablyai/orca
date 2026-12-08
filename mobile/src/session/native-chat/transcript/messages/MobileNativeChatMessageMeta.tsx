import { useContext } from 'react'
import { Pressable, View } from 'react-native'
import { Ellipsis } from '../../../../components/icons/app-icons'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { MobileNativeChatRewindButton } from '../message-actions/MobileNativeChatRewindButton'
import { MobileNativeChatResponseActions } from '../message-actions/MobileNativeChatResponseActions'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import {
  MobileSourceCopyButton,
  paddedIconButton
} from '../../../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { stylesSheet } from './mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

/** A reply's copy and ⋯ (its time, fork and the rest); your own message shows Rewind while the chat can, Copy, and ⋯. */
export function MobileNativeChatMessageMeta({
  message,
  rewindable
}: {
  message: NativeChatMessage
  rewindable?: true
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  if (message.role === 'user') {
    // Desktop's copy beside Rewind, plus ⋯ on the bubble's edge so iOS and Android share one discoverable menu.
    const copyText = nativeChatMessageCopyText(message)
    return rewindable || copyText.length > 0 ? (
      <View style={styles.meta}>
        <View style={styles.metaActions}>
          {rewindable ? <MobileNativeChatRewindButton itemId={message.id} /> : null}
          {copyText.length > 0 ? (
            <MobileSourceCopyButton
              key={message.id}
              text={copyText}
              padded
              accessibilityLabel={t('chat.message.copyMessage', 'Copy message')}
            />
          ) : null}
          {/* Last, on the bubble's edge, so Rewind coming or going never moves it. */}
          <Pressable
            style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
            accessibilityRole="button"
            accessibilityLabel={t('chat.message.moreActions', 'More actions')}
            onPress={() => openActions(message, 'press', rewindable ? { rewindable } : undefined)}
          >
            <Ellipsis size={16} color={colors.textMuted} />
          </Pressable>
        </View>
      </View>
    ) : null
  }
  // A row of tool work alone says nothing to act on; an image or visual reply still has ⋯.
  const content = deriveNativeChatRowContent(message.blocks)
  if (!content.hasText && !content.hasImages) {
    return null
  }
  return (
    <View style={[styles.meta, styles.metaReply]}>
      <View style={styles.metaReplyActions}>
        <MobileNativeChatResponseActions
          message={message}
          copyText={nativeChatMessageCopyText(message)}
        />
      </View>
    </View>
  )
}

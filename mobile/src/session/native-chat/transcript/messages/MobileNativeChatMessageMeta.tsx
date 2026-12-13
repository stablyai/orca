import { View } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { MobileNativeChatResponseActions } from '../message-actions/MobileNativeChatResponseActions'
import { stylesSheet } from './mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

/** A reply's copy and ⋯ (its time, fork and the rest); your own message shows nothing (long-press opens its menu). */
export function MobileNativeChatMessageMeta({
  message
}: {
  message: NativeChatMessage
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  if (message.role === 'user') {
    // Your own message carries nothing under it; long-press opens its actions sheet.
    return null
  }
  // A row of tool work alone says nothing to act on; an image or visual reply still has ⋯.
  const content = deriveNativeChatRowContent(message.blocks)
  if (!content.hasText && !content.hasImages) {
    return null
  }
  return (
    <View style={styles.metaActions}>
      <MobileNativeChatResponseActions
        message={message}
        copyText={nativeChatMessageCopyText(message)}
      />
    </View>
  )
}

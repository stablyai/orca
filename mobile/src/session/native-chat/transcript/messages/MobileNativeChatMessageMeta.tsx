import { useContext } from 'react'
import { Ellipsis } from 'lucide-react-native'
import { Pressable, View } from '../../../../ui/primitives'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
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
import { transcriptPressed } from './mobile-native-chat-message-styles'

/** A reply's copy and ⋯ (its time, fork and the rest); your own message shows Rewind while the chat can, Copy, and ⋯. */
export function MobileNativeChatMessageMeta({
  message,
  rewindable
}: {
  message: NativeChatMessage
  rewindable?: true
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  if (message.role === 'user') {
    // Desktop's copy beside Rewind, plus ⋯ on the bubble's edge so iOS and Android share one discoverable menu.
    const copyText = nativeChatMessageCopyText(message)
    return rewindable || copyText.length > 0 ? (
      <View className="flex-row items-center gap-2">
        {/* 32 pt boxes 12 apart so their 44 pt targets meet without overlapping; -8 pt ends Copy's
            16 pt glyph on the bubble's edge. */}
        <View className="-mr-2 flex-row items-center gap-3">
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
            style={({ pressed }) => [paddedIconButton, pressed && transcriptPressed]}
            accessibilityRole="button"
            accessibilityLabel={t('chat.message.moreActions', 'More actions')}
            onPress={() => openActions(message, 'press', rewindable ? { rewindable } : undefined)}
          >
            <Icon icon={Ellipsis} size={16} color={colors.mutedForeground} />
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
    // 24 pt from a reply's last line to its glyphs, which sit 8 pt into their 32 pt boxes; Copy's box
    // starts 8 pt left of the prose edge, so its glyph sits on it.
    <View className="mt-4 flex-row items-center gap-2">
      <View className="-ml-2 flex-row items-center">
        <MobileNativeChatResponseActions
          message={message}
          copyText={nativeChatMessageCopyText(message)}
        />
      </View>
    </View>
  )
}

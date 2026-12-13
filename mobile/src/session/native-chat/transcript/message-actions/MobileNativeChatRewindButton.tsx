import { useContext } from 'react'
import { Pressable, View } from 'react-native'
import { Undo2 } from 'lucide-react-native'
import {
  CHAT_ACTION_GLYPH,
  chatActionButton,
  chatActionIcon,
  chatActionStart
} from '../../../../components/code-presentation/MobileSourceCopyButton'
import { MobileNativeChatRewindContext } from './mobile-native-chat-rewind-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

/** Desktop's "Rewind to here" beside a user row's Copy; renders nothing where the chat can't rewind to it. */
export function MobileNativeChatRewindButton({
  itemId,
  first
}: {
  itemId: string
  /** No Copy before it. */
  first: boolean
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const rewind = useContext(MobileNativeChatRewindContext)
  const { openRewind } = useContext(MobileNativeChatRowOverlaysContext)
  if (!rewind?.eligibleItemIds.has(itemId)) {
    return null
  }
  // Offered only while the chat can rewind now; its slot stays so the row never jumps at turn start or end.
  if (rewind.disabledReason !== null) {
    return <View style={placeholder} />
  }
  const label = t('chat.messageActionsSheet.rewind', 'Rewind to here')
  return (
    <Pressable
      style={({ pressed }) => [chatActionButton, first && chatActionStart, pressed && pressedStyle]}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => openRewind(itemId)}
    >
      <Undo2 {...chatActionIcon} color={colors.textMuted} />
    </Pressable>
  )
}

const placeholder = { width: CHAT_ACTION_GLYPH, height: CHAT_ACTION_GLYPH }

import { useContext } from 'react'
import { Undo2 } from 'lucide-react-native'
import { paddedIconButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { MobileNativeChatRewindContext } from './mobile-native-chat-rewind-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Pressable, View } from '../../../../ui/primitives'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { transcriptPressed } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

/** Desktop's "Rewind to here" beside a user row's Copy; renders nothing where the chat can't rewind to it. */
export function MobileNativeChatRewindButton({ itemId }: { itemId: string }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const rewind = useContext(MobileNativeChatRewindContext)
  const { openRewind } = useContext(MobileNativeChatRowOverlaysContext)
  if (!rewind?.eligibleItemIds.has(itemId)) {
    return null
  }
  // Offered only while the chat can rewind now; its slot stays so the row never jumps at turn start or end.
  if (rewind.disabledReason !== null) {
    // Matches paddedIconButton's 32 pt layout box without its negative-margin touch bleed.
    return <View className="size-8" />
  }
  const label = t('chat.messageActionsSheet.rewind', 'Rewind to here')
  return (
    <Pressable
      style={({ pressed }) => [paddedIconButton, pressed && transcriptPressed]}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => openRewind(itemId)}
    >
      <Icon icon={Undo2} size={16} color={colors.mutedForeground} />
    </Pressable>
  )
}

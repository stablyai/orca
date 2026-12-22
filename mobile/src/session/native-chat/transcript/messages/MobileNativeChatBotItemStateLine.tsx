import { useContext } from 'react'
import { Pressable, Text } from 'react-native'
import { BotChatOpenContext } from '../../../../bots/bot-item-open'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { botItemsCardState } from './mobile-native-chat-bot-items-card'
import {
  botItemsCardType,
  mobileNativeChatBotItemNoteStyles as stylesSheet
} from './mobile-native-chat-bot-item-note-styles'

/** Where an item ended and who changed it; it opens the chat that did, when that is another one. */
export function MobileNativeChatBotItemStateLine({
  state,
  fontScale
}: {
  state: ReturnType<typeof botItemsCardState>
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const openChat = useContext(BotChatOpenContext)
  const { chat, text } = state
  const line = (
    <Text numberOfLines={2} style={[styles.sub, botItemsCardType(fontScale).sub]}>
      {text}
    </Text>
  )
  return chat && openChat ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${text}, ${t('bots.items.chat.openChat', 'Open {{chat}}', { chat: chat.name })}`}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={() => openChat(chat)}
      style={({ pressed }) => pressed && pressedStyle}
    >
      {line}
    </Pressable>
  ) : (
    line
  )
}

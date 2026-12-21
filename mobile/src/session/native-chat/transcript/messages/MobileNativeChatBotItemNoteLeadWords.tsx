// The words before a bot-item note's chips; a linked worker's name opens that worker, in the same wrapping text.
import { useContext } from 'react'
import { Text, type StyleProp, type TextStyle } from 'react-native'
import type { BotItemNoteLineLink } from '../../../../../../src/shared/bots/bot-item-note-lines'
import { dispatchOpener } from '../agent-messages/mobile-agent-dispatch-opener'
import { MobileAgentMessageOpenContext } from '../agent-messages/mobile-agent-message-context'

export function MobileNativeChatBotItemNoteLeadWords({
  before,
  link,
  style
}: {
  before: string
  link?: BotItemNoteLineLink
  style: StyleProp<TextStyle>
}): React.JSX.Element | null {
  const openSender = useContext(MobileAgentMessageOpenContext)
  const open = link?.dispatchId ? dispatchOpener(openSender, link.dispatchId, link.name) : null
  const words = [before, link?.name, link?.after].filter(Boolean).join(' ')
  if (!words) {
    return null
  }
  if (!open || !link) {
    return <Text style={style}>{words}</Text>
  }
  return (
    <Text style={style}>
      {before ? `${before} ` : null}
      <Text accessibilityRole="link" onPress={open}>
        {link.name}
      </Text>
      {link.after ? ` ${link.after}` : null}
    </Text>
  )
}

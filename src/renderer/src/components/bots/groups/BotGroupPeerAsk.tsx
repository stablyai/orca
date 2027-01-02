import { useState, type ReactNode } from 'react'
import { useNativeChatDisclosure } from '@/components/native-chat/messages/disclosure/native-chat-disclosure-store'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'

/** What one member asked another, over the answer. Once it has served, the answer folds under the question, but
 *  not under a reader who has scrolled up and may be on it. */
export function BotGroupPeerAsk({
  message,
  settled,
  findActive,
  readerAtEnd,
  children
}: {
  message: BotGroupMessage
  /** The asker has read the answer and spoken since. */
  settled: boolean
  findActive: boolean
  readerAtEnd: () => boolean
  children: ReactNode
}): React.JSX.Element {
  const { open: disclosed, setOpen } = useNativeChatDisclosure(
    `bot-group-ask:${message.id}`,
    !settled
  )
  const [seenSettled, setSeenSettled] = useState(settled)
  const [held, setHeld] = useState(false)
  if (settled !== seenSettled) {
    setSeenSettled(settled)
    setHeld(settled && !readerAtEnd())
  }
  const open = disclosed || held || findActive
  const toggle = () => {
    setHeld(false)
    setOpen(!open)
  }
  return (
    <>
      <BotGroupPeerRequestLine message={message} disclosure={settled ? { open, toggle } : null} />
      {open ? children : null}
    </>
  )
}

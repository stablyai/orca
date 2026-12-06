import { useContext, type ReactNode } from 'react'
import { View } from '../../../../ui/primitives'
import {
  MobileNativeChatComposerPresenceContext,
  MobileNativeChatQueueAbovePromptContext
} from '../../lower-region/mobile-native-chat-lower-region-context'
import { QUEUE_CLASS } from './mobile-native-chat-queued-message-styles'

export function MobileNativeChatQueueFrame({
  box = false,
  editing,
  children
}: {
  box?: boolean
  editing: boolean
  children: ReactNode
}) {
  const composerPresent = useContext(MobileNativeChatComposerPresenceContext)
  // Native keeps the composer mounted (hidden) under a prompt, so presence alone cannot tell.
  const abovePrompt = useContext(MobileNativeChatQueueAbovePromptContext)
  // A full editor, or no composer below, lets the card shrink with the room it has.
  const inline = editing || !composerPresent || abovePrompt
  return (
    <View
      testID={box ? 'queued-box' : undefined}
      className={
        box
          ? abovePrompt
            ? QUEUE_CLASS.boxClosed
            : inline
              ? QUEUE_CLASS.boxInline
              : QUEUE_CLASS.box
          : abovePrompt
            ? QUEUE_CLASS.listClosed
            : inline
              ? QUEUE_CLASS.listInline
              : QUEUE_CLASS.list
      }
    >
      {children}
    </View>
  )
}

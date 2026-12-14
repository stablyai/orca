import type { ReactNode } from 'react'
import {
  NativeChatRoomContext,
  type useNativeChatComposerMentions
} from './native-chat-composer-room'
import { NativeChatBotChatChooserContext } from './native-chat-room-context'
import { NativeChatComposerHostOfflineContext } from './attachments/uploads/native-chat-upload-refusal-copy'

/** What a composer's `@` list and its bot pills read: the room's members and the chat chooser. */
export function NativeChatComposerRoomProvider({
  mentions,
  hostOffline = false,
  children
}: {
  mentions: Pick<ReturnType<typeof useNativeChatComposerMentions>, 'roomContext' | 'chooser'>
  hostOffline?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <NativeChatComposerHostOfflineContext value={hostOffline}>
      <NativeChatRoomContext.Provider value={mentions.roomContext}>
        <NativeChatBotChatChooserContext.Provider value={mentions.chooser}>
          {children}
        </NativeChatBotChatChooserContext.Provider>
      </NativeChatRoomContext.Provider>
    </NativeChatComposerHostOfflineContext>
  )
}

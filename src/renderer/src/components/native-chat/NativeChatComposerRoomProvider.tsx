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
  uploadCtx = null,
  children
}: {
  mentions: Pick<ReturnType<typeof useNativeChatComposerMentions>, 'roomContext' | 'chooser'>
  uploadCtx?: { hostOffline: boolean; scope?: string } | null
  children: ReactNode
}): React.JSX.Element {
  return (
    <NativeChatComposerHostOfflineContext value={uploadCtx}>
      <NativeChatRoomContext.Provider value={mentions.roomContext}>
        <NativeChatBotChatChooserContext.Provider value={mentions.chooser}>
          {children}
        </NativeChatBotChatChooserContext.Provider>
      </NativeChatRoomContext.Provider>
    </NativeChatComposerHostOfflineContext>
  )
}

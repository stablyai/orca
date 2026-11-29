import type { ReactNode } from 'react'
import type { MobileNativeChatController } from '../../mobile-native-chat-controller-contract'
import { useMobileNativeChatOfflineSends } from '../delivery/mobile-native-chat-offline-sends'
import { MobileNativeChatPromptSuggestionContext } from './mobile-native-chat-prompt-suggestion-context'

/** Hands the chat's composer the controller's suggestion, withheld while a message queued offline still waits to go. */
export function MobileNativeChatPromptSuggestionProvider({
  controller,
  children
}: {
  controller: Pick<MobileNativeChatController, 'nativeChatPromptSuggestion' | 'chatDraftKey'>
  children: ReactNode
}): React.JSX.Element {
  const queued = useMobileNativeChatOfflineSends(controller.chatDraftKey).length > 0
  return (
    <MobileNativeChatPromptSuggestionContext.Provider
      value={queued ? null : controller.nativeChatPromptSuggestion}
    >
      {children}
    </MobileNativeChatPromptSuggestionContext.Provider>
  )
}

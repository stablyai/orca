import type { ReactNode } from 'react'
import type { MobileNativeChatController } from '../../mobile-native-chat-controller-contract'
import { useMobileNativeChatOfflineSends } from '../delivery/mobile-native-chat-offline-sends'
import { MobileNativeChatPromptSuggestionContext } from './mobile-native-chat-prompt-suggestion-context'

/** Hands the chat's composer the controller's suggestion, withheld while a turn can be stopped or a
 *  message (queued offline, or sent and not yet in the transcript) still waits on the agent. */
export function MobileNativeChatPromptSuggestionProvider({
  controller,
  children
}: {
  controller: Pick<
    MobileNativeChatController,
    'nativeChatPromptSuggestion' | 'chatDraftKey' | 'chatPending' | 'nativeChatCanStop'
  >
  children: ReactNode
}): React.JSX.Element {
  const queued = useMobileNativeChatOfflineSends(controller.chatDraftKey).length > 0
  // A terminal chat has no structured turn state, so its running turn and unechoed sends hold it here.
  const held = queued || controller.chatPending.length > 0 || controller.nativeChatCanStop
  return (
    <MobileNativeChatPromptSuggestionContext.Provider
      value={held ? null : controller.nativeChatPromptSuggestion}
    >
      {children}
    </MobileNativeChatPromptSuggestionContext.Provider>
  )
}

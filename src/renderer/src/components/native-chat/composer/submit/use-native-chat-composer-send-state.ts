import { nativeChatComposerSendState } from './native-chat-composer-send-state'
import { nativeChatAlternateChordAvailable } from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { useNativeChatComposerSendShortcut } from '../editor/use-native-chat-composer-send-shortcut'

type SendStateInput = Parameters<typeof nativeChatComposerSendState>[0]

/** The composer's Send/Stop offer, with the alternate chord withdrawn wherever the send key took it. */
export function useNativeChatComposerSendState(
  input: Omit<SendStateInput, 'alternateChordAvailable'>
): ReturnType<typeof nativeChatComposerSendState> {
  return nativeChatComposerSendState({
    ...input,
    alternateChordAvailable: nativeChatAlternateChordAvailable(useNativeChatComposerSendShortcut())
  })
}

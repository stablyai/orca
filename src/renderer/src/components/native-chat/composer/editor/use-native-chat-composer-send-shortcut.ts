import { useAppStore } from '@/store'
import {
  DEFAULT_NATIVE_CHAT_SEND_SHORTCUT,
  type NativeChatSendShortcut
} from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'

/** The key that sends a chat message; absent in an older profile means plain Enter. */
export function useNativeChatComposerSendShortcut(): NativeChatSendShortcut {
  return useAppStore(
    (state) => state.settings?.nativeChatSendShortcut ?? DEFAULT_NATIVE_CHAT_SEND_SHORTCUT
  )
}

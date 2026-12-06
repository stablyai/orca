import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'

// Native fields take no hardware-key events here; only the web field accepts with Tab.
export function useMobileNativeChatSuggestionKey(
  _fieldRef: RefObject<TextInputInstance | null>,
  _accept: () => boolean
): void {}

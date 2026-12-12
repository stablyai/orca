import { createContext, useContext } from 'react'
import type { NativeChatModPanes } from './use-native-chat-mod-panes'

/** The chat screen's mod panes, for the header's panel toggle; null on a screen without them. */
export const NativeChatModPanesContext = createContext<NativeChatModPanes | null>(null)

export function useNativeChatModPanesContext(): NativeChatModPanes | null {
  return useContext(NativeChatModPanesContext)
}

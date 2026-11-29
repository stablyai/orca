import { createContext } from 'react'
import type { MobileNativeChatPromptSuggestion } from './use-mobile-native-chat-prompt-suggestion-offer'

/** The suggestion the chat's composer may offer; null while the chat holds a message not yet sent. */
export const MobileNativeChatPromptSuggestionContext =
  createContext<MobileNativeChatPromptSuggestion | null>(null)

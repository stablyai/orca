import { createContext } from 'react'
import type { NativeChatVoiceCall } from './use-native-chat-voice-call'

/** The chat's voice call; absent where a chat cannot take one (terminal-backed chats). */
export const NativeChatVoiceCallContext = createContext<NativeChatVoiceCall | null>(null)

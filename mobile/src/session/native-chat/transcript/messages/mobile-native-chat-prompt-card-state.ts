import { createContext } from 'react'

/** Whether the chat's answer card is on screen or folded into its strip; null when it has none. */
export const MobileNativeChatPromptCardStateContext = createContext<'shown' | 'folded' | null>(null)

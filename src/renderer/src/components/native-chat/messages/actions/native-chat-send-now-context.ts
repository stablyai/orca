import { createContext } from 'react'

/** Delivers a message the agent holds for its running step; absent where the pane cannot. */
export const NativeChatSendNowContext = createContext<
  ((clientMessageId: string) => Promise<unknown>) | undefined
>(undefined)

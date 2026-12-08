import { createContext, useContext } from 'react'

/** The dock's usage-limit card is showing; `autoResumes` while Orca will continue the chat itself,
 *  `waiting` until Continue applies (an unknown reset waits too): a send before then fails at once. */
export type NativeChatUsageLimitShown = { autoResumes: boolean; waiting: boolean }

const NativeChatUsageLimitShownContext = createContext<NativeChatUsageLimitShown | null>(null)

export const NativeChatUsageLimitShownProvider = NativeChatUsageLimitShownContext.Provider

export function useNativeChatUsageLimitShown(): NativeChatUsageLimitShown | null {
  return useContext(NativeChatUsageLimitShownContext)
}

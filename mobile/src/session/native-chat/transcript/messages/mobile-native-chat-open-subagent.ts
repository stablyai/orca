import { createContext, useContext } from 'react'

/** What a subagent row offers: open that child's transcript in the full-screen sheet. */
export type MobileNativeChatOpenSubagent = {
  open: (agentId: string) => void
  /** Ids whose child rows this chat actually holds; absent rows offer no open. */
  available: ReadonlySet<string>
}

export const MobileNativeChatOpenSubagentContext =
  createContext<MobileNativeChatOpenSubagent | null>(null)

export function useMobileNativeChatOpenSubagent(): MobileNativeChatOpenSubagent | null {
  return useContext(MobileNativeChatOpenSubagentContext)
}

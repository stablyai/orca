import { createContext } from 'react'

/** Set inside a subagent sheet: rows drop their turn actions and prompt cards line up with the rows. */
export const NativeChatInSubagentSheet = createContext(false)

/** Which agent's prompt waits on the person: undefined none, null the main agent. Its own context, so
 *  transcript rows that read it skip the sheet's other changes. */
export const NativeChatWaitingAgent = createContext<string | null | undefined>(undefined)

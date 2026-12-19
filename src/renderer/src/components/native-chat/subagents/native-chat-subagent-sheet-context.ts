import { createContext } from 'react'

/** Set inside a subagent sheet: rows drop their turn actions and prompt cards line up with the rows. */
export const NativeChatInSubagentSheet = createContext(false)

/** The subagent whose rows a list draws, or null for the conversation's own rows. */
export const NativeChatSubagentIdContext = createContext<string | null>(null)

import { createContext } from 'react'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'

/** Roster entries record the effort but not which provider reported it. */
export const NativeChatSubagentProvider = createContext<AgentType | undefined>(undefined)

/** Set inside a subagent sheet: rows drop their turn actions and prompt cards line up with the rows. */
export const NativeChatInSubagentSheet = createContext(false)

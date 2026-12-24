import { createContext, useContext, useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../../shared/collections/listener-set'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat/native-chat-types'
import { normalizeSubagentState } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'

/** Set inside a subagent sheet: rows drop their turn actions and prompt cards line up with the rows. */
export const NativeChatInSubagentSheet = createContext(false)

/** The subagents whose prompts wait on the person, for one chat pane. */
export function createNativeChatWaitingSubagents(initial: readonly string[] = []) {
  const listeners = createListenerSet()
  let waiting: ReadonlySet<string> = new Set(initial)
  return {
    subscribe: listeners.subscribe,
    has: (agentId: string) => waiting.has(agentId),
    replace: (agentIds: readonly string[]) => {
      const next = new Set(agentIds)
      if (next.size === waiting.size && [...next].every((id) => waiting.has(id))) {
        return
      }
      waiting = next
      listeners.notify()
    }
  }
}

/** Holds a store, not the ids, so a prompt redraws only the rows whose answer changes. */
export const NativeChatWaitingSubagents = createContext(createNativeChatWaitingSubagents())

const subscribeToNothing = () => () => {}

/** Whether any one of these subagents is both still working and waiting on the person. */
export function useNativeChatSubagentNeedsYou(agents: readonly NativeChatSubagentEntry[]): boolean {
  const waiting = useContext(NativeChatWaitingSubagents)
  const working = agents.filter((agent) => normalizeSubagentState(agent.state) === 'working')
  const read = () => working.some((agent) => waiting.has(agent.id))
  return useSyncExternalStore(working.length ? waiting.subscribe : subscribeToNothing, read, read)
}

import { createContext } from 'react'

/** What `/resume` opens: a conversation's own agent history, resumable in place, or the whole
 *  home-workspace history of a room or a bot's Home Chat, where a pick opens in its own tab. */
export type NativeChatSessionHistoryScope = 'conversation' | 'workspace'

export const NativeChatSessionHistoryScopeContext =
  createContext<NativeChatSessionHistoryScope>('conversation')

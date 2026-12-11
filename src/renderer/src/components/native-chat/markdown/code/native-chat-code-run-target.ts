import { createContext } from 'react'

/** Where a reply's shell blocks run and where their output goes: the chat's workspace panel and
 *  its composer. Null unless the chat's workspace offers that panel, so no block offers to run. */
export type NativeChatCodeRunTarget = {
  worktreeId: string
  draftScopeKey: string
  composerTabId: string
}

export const NativeChatCodeRunTargetContext = createContext<NativeChatCodeRunTarget | null>(null)

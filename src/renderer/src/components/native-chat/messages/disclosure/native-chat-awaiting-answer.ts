import { createContext, useContext } from 'react'

/** The main agent's question or approval waits on the reader, here or in its terminal. */
export const NativeChatAwaitingAnswerContext = createContext(false)

/** Open by default while the live turn waits on the reader, so the card's lead-up stays readable. */
export function useNativeChatOpensWhileAwaiting(turnIsWorking: boolean | undefined): boolean {
  return useContext(NativeChatAwaitingAnswerContext) && turnIsWorking === true
}

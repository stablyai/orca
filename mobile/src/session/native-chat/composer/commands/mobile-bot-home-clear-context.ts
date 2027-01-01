import { createContext } from 'react'
import type { MobileBotHomeClearState } from './mobile-bot-home-clear'

type MobileBotHomeClearContextValue = {
  state: MobileBotHomeClearState
  requestClear: () => void
}

/** Provided on a Bot Home Chat route so the composer can offer a clear button without prop drilling. */
export const MobileBotHomeClearContext = createContext<MobileBotHomeClearContextValue | null>(null)

import { createContext } from 'react'

/** Stops following the list's end, so what the reader opens grows below the tapped row. */
export const MobileNativeChatLeaveTailContext = createContext<(() => void) | null>(null)

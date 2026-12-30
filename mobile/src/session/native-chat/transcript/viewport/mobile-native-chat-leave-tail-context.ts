import { createContext } from 'react'

/** Before a row opens or closes: opening stops following the list's end, so the text grows below the
 *  tapped row; either one follows again if that leaves the reader at the end. */
export const MobileNativeChatLeaveTailContext = createContext<((opening: boolean) => void) | null>(
  null
)

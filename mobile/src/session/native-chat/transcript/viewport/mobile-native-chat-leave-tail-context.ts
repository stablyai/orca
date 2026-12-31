import { createContext } from 'react'

/** Before the reader opens or closes a row: the rows around it slide, and opening stops following the
 *  list's end, so the text grows below the tapped row; either one follows again if that leaves the
 *  reader at the end. `atEnd` keeps following: the row is still being written at the end. */
export type MobileNativeChatRowToggle = (opening: boolean, atEnd?: boolean) => void

export const MobileNativeChatLeaveTailContext = createContext<MobileNativeChatRowToggle | null>(
  null
)

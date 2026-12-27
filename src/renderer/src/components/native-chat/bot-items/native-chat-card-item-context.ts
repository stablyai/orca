import { createContext } from 'react'

/** The one item an item card is headed by, so rows in it need not name it again; null outside one. */
export const NativeChatCardItemContext = createContext<string | null>(null)

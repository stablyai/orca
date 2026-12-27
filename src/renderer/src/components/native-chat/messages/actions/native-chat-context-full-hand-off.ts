import { createContext } from 'react'

/** Hand off for the transcript's last row, when that row says the context is full; null where the
 *  chat cannot hand off. */
export const NativeChatContextFullHandOffContext = createContext<{
  rowId: string
  preparing: boolean
  open: () => void
} | null>(null)

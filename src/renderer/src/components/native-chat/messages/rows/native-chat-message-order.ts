import { createContext } from 'react'

/**
 * The row's index in the transcript. Virtualization and stream completion mount rows out of
 * sequence, and the a2ui pending-update queues replay in transcript order, not mount order.
 */
export const NativeChatMessageOrderContext = createContext<number | undefined>(undefined)

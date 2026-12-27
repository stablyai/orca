import { createContext } from 'react'

/**
 * The row message's timestamp: the transcript order the a2ui queues replay in. Virtualization
 * and stream completion mount rows out of sequence, and history loading prepends — a row index
 * would describe one revision of the list, a message's timestamp is stable for its life. Equal
 * or missing ranks tie into mount order.
 */
export const MobileNativeChatMessageOrderContext = createContext<number | undefined>(undefined)

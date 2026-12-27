import { createContext } from 'react'

/**
 * The row message's timestamp: the transcript order the a2ui queues replay in. A slot index
 * describes one revision of the slot array — history loading prepends and every retained index
 * shifts under it — while a message's timestamp is stable for the message's life. Equal or
 * missing ranks tie into mount order.
 */
export const NativeChatMessageOrderContext = createContext<number | undefined>(undefined)

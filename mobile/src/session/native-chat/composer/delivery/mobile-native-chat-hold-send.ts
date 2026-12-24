import { createContext } from 'react'

/** What holding Send does in a chat with no follow-up to choose: a room picks a time for its draft. */
export const MobileNativeChatHoldSendContext = createContext<(() => void) | undefined>(undefined)

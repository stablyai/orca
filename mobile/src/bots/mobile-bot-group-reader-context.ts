import { createContext } from 'react'

/** Whether the reader has scrolled up from the newest post, and how a row opened by hand stops
 *  the room following it. */
export const MobileBotGroupReaderContext = createContext({ away: false, leaveTail: () => {} })

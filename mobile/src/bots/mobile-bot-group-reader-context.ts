import { createContext } from 'react'

/** Whether the reader has scrolled up from the newest post, and how a row opened by hand stops
 *  the room following it until the returned function is called. */
export const MobileBotGroupReaderContext = createContext({ away: false, holdTail: () => () => {} })

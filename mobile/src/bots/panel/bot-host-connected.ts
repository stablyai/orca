import { createContext } from 'react'

/** The bot's host answers right now. The panel's `online` leaves short drops out, so what a drop cuts
 *  off, to be read again once it is back, goes by this. */
export const BotHostConnectedContext = createContext(true)

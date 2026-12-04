import { createContext } from 'react'

/** True where the item floats over the app (the Activity popover): its web links open their Orca browser
 *  tab in the background, so the workspace and focus stay put and the floating item stays open. */
export const BotItemLinksInBackgroundContext = createContext(false)

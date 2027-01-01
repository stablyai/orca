import { createContext } from 'react'

/** The page that stands beside Settings' list, to light its row; null where the list has the screen to itself. */
export const OpenSettingsPageContext = createContext<string | null>(null)

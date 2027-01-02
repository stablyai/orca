import { createContext } from 'react'

/** The width a pane gives its screens, when two of them share the window; null for a screen with the window to itself. */
export const PaneWidthContext = createContext<number | null>(null)

import { createContext } from 'react'

/** The width a pane gives its screens, when two of them share the window; null for a screen with the window to itself. */
export const PaneWidthContext = createContext<number | null>(null)

/** On a half-folded phone, where the hinge crosses a screen that has the panes' whole width; what docks beside it starts past it. */
export const PaneHingeContext = createContext<{ start: number; end: number } | null>(null)

import { createContext } from 'react'

/** The width a pane gives its screens, when two of them share the window; null for a screen with the window to itself. */
export const PaneWidthContext = createContext<number | null>(null)

/** On a half-folded phone the hinge crosses a screen that has the panes' whole width: its gap, and the room past it for what docks beside the screen. */
export const PaneHingeContext = createContext<{ gap: number; past: number } | null>(null)

/** Whether this is the page beside its screen's own list, which has the offline line. */
export const BesideOwnListContext = createContext(false)

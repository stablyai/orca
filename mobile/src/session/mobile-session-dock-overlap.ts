import { createContext } from 'react'

// How far the phone dock's open keys reach up over the terminal, which lifts its output like the
// keyboard does. The content row owns it: the dock reports it, the active content reads it.
export const MobileSessionDockOverlapContext = createContext(0)

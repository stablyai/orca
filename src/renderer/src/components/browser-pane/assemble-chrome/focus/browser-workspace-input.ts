import { createContext } from 'react'

// A visible page can keep painting while a different workspace owns keyboard input.
export const BrowserWorkspaceInput = createContext(true)

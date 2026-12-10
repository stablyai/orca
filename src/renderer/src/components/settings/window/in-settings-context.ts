import { createContext, useContext } from 'react'

// Settings floats over a live workspace, so "Settings is open" no longer says where a click came from.
const InSettingsContext = createContext(false)

export const InSettingsProvider = InSettingsContext.Provider

/** Whether this component renders inside Settings rather than in the workspace behind it. */
export function useInSettings(): boolean {
  return useContext(InSettingsContext)
}

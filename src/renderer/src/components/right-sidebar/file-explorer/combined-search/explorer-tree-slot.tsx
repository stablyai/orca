import React, { createContext, useContext } from 'react'

const ExplorerTreeContext = createContext<React.ReactNode>(null)

/** Hands the tree past the search pane, so a tree update does not re-render the search around it. */
export const ExplorerTreeProvider = ExplorerTreeContext.Provider

export function ExplorerTreeSlot(): React.ReactNode {
  return useContext(ExplorerTreeContext)
}

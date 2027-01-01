import { createContext, useContext } from 'react'

/** The size of a round button in the side strip and the gap inside a capsule of them, which its height decides. */
export const SideRailButtonContext = createContext({ size: 48, gap: 4 })

export const useSideRailButton = (): { size: number; gap: number } =>
  useContext(SideRailButtonContext)

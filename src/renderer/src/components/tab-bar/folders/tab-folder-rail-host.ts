import { createContext } from 'react'

/** Where a tab strip draws its folder rail: the row above it, owned by the strip's header; null
 *  while that row mounts, undefined for a strip whose header has no such row. */
export const TabFolderRailHost = createContext<HTMLElement | null | undefined>(undefined)

/** The name of the folder whose tabs the strip shows, which their titles need not repeat. */
export const TabFolderOpenName = createContext<string | null>(null)

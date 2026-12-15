import { createContext, useContext } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** True inside a grid view cell, whose header takes the title-bar row; its tab strips reserve no app chrome. */
export const GridViewCellContext = createContext(false)

/**
 * Grid cells all show, but only the active workspace's cell owns input: focus, focused split groups,
 * editor commands and chat typing stay there. True outside a grid cell.
 */
export function useOwnsInputInCell(worktreeId: string): boolean {
  const inGridCell = useContext(GridViewCellContext)
  return useAppStoreKey(
    'activeWorktreeId',
    (activeWorktreeId) => !inGridCell || activeWorktreeId === worktreeId
  )
}

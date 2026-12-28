import { useCallback, useRef, useState } from 'react'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { getExplorerDisplayDepth } from './file-explorer-display-root'
import type { FileExplorerRevealGenerations } from './file-explorer-reveal-generations'

type RevealTargetReadInputs = {
  dirCache: Record<string, DirCache>
  loadDir: (dirPath: string, depth: number, options?: { force?: boolean }) => Promise<boolean>
  worktreePath: string | null
}

export function useRevealTargetRead(
  gens: FileExplorerRevealGenerations,
  { dirCache, loadDir, worktreePath }: RevealTargetReadInputs
): (parentDirPath: string, targetPath: string) => boolean {
  const checkingRef = useRef<number | null>(null)
  const [checkedToken, setCheckedToken] = useState<number | null>(null)

  return useCallback(
    (parentDirPath, targetPath) => {
      if (dirCache[parentDirPath]?.children.some((row) => row.path === targetPath)) {
        return true
      }
      const token = gens.expandToken()
      if (checkedToken === token) {
        return true
      }
      if (checkingRef.current !== token) {
        checkingRef.current = token
        // A rename can rekey the active tab before its directory refresh reaches the tree.
        void loadDir(parentDirPath, getExplorerDisplayDepth(worktreePath, parentDirPath) - 1, {
          force: true
        }).then(() => {
          if (gens.isExpandCurrent(token)) {
            setCheckedToken(token)
          }
        })
      }
      return false
    },
    [checkedToken, dirCache, gens, loadDir, worktreePath]
  )
}

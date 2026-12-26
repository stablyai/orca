import { useEffect, useState, type RefObject } from 'react'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import { markWorktreeCatchUpPayload } from '@/runtime/files/watching/worktree-file-change-event'
import {
  localWatchRoot,
  revalidateWatchRoot,
  watchRootStatus,
  type HeldWatchRoots
} from './editor-external-watch-local-roots'
import type { SymlinkedTabFolderWatches } from './editor-external-watch-symlink-folders'
import type { ExplorerLinkedFolders } from './explorer-linked-folders'

/**
 * Asks main again for a root it refused as too large for the Explorer. Call it after the folder watches sync: a root still
 * held once the Explorer let go is needed by a tab or a workspace.
 */
export function useRefusedRootRewatch(
  explorerLinks: ExplorerLinkedFolders,
  symlinkedFolders: SymlinkedTabFolderWatches,
  heldWatchRootsRef: RefObject<HeldWatchRoots>,
  onCatchUp: (payload: FsChangedPayload) => void
): void {
  const [refusedRoots, setRefusedRoots] = useState<readonly string[]>([])

  useEffect(
    () =>
      window.api.fs.onFsChanged(({ linkTooLarge, worktreePath }) => {
        if (linkTooLarge) {
          setRefusedRoots((roots) => [...roots, worktreePath])
        }
      }),
    []
  )

  useEffect(() => {
    const explorerPaths = new Set([...explorerLinks.values()].flat())
    const released = refusedRoots.filter((path) => !explorerPaths.has(path))
    if (released.length === 0) {
      return
    }
    const heldWatchRoots = heldWatchRootsRef.current
    setRefusedRoots((roots) => roots.filter((path) => !released.includes(path)))
    for (const worktreePath of released) {
      const root = localWatchRoot(worktreePath)
      void revalidateWatchRoot(heldWatchRoots, root, (error) =>
        console.warn('[filesystem-watch] failed to rewatch repointed root', error)
      )?.then(() => {
        symlinkedFolders.noteSettled(worktreePath, heldWatchRoots)
        if (watchRootStatus(heldWatchRoots, root) === 'watching') {
          onCatchUp(
            markWorktreeCatchUpPayload({
              worktreePath,
              events: [{ kind: 'overflow', absolutePath: worktreePath }],
              resync: true
            })
          )
        }
      })
    }
  }, [refusedRoots, explorerLinks, symlinkedFolders, heldWatchRootsRef, onCatchUp])
}

import { useCallback, useMemo, useRef } from 'react'
import { getRelativePathInsideRoot } from '@/lib/path'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import type { PendingExplorerReveal } from '@/store/slices/editor/explorer/explorer-dir-state'
import type { DirCache } from '../tree/file-explorer-types'
import type { FileExplorerRevealGenerations } from './file-explorer-reveal-generations'
import { NON_ASCII } from '../../../../../../shared/quick-open/quick-open-path-search'
import {
  getRevealTarget,
  resolveListedRevealTarget,
  type ListedRevealTarget
} from './file-explorer-paths'

const NO_LISTED_DIRS: Record<string, DirCache> = {}

type ListedRevealTargetInputs = {
  pendingExplorerReveal: PendingExplorerReveal | null
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath: string | null
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
}

/** The pending reveal spelled as the tree lists it; hosts that do not fold keep the requested spelling. */
export function useListedRevealTarget({
  pendingExplorerReveal,
  activeWorktreeId,
  worktreePath,
  displayRootPath,
  dirCache,
  loadingDirPaths
}: ListedRevealTargetInputs): ListedRevealTarget | null {
  const showGitIgnoredFiles = useAppStoreKey('settings', (s) => s?.showGitIgnoredFiles ?? true)
  const requested = useMemo((): ListedRevealTarget | null => {
    if (
      !pendingExplorerReveal ||
      !activeWorktreeId ||
      pendingExplorerReveal.worktreeId !== activeWorktreeId ||
      !worktreePath
    ) {
      return null
    }

    if (getRelativePathInsideRoot(pendingExplorerReveal.filePath, worktreePath) === null) {
      return null
    }
    const target = getRevealTarget(
      displayRootPath ?? worktreePath,
      pendingExplorerReveal.filePath,
      showGitIgnoredFiles
    )
    return target && { ...target, listedAncestorCount: target.ancestorDirs.length }
  }, [activeWorktreeId, pendingExplorerReveal, worktreePath, displayRootPath, showGitIgnoredFiles])

  const foldUnicode =
    requested !== null &&
    NON_ASCII.test(requested.targetPath) &&
    worktreeHostFoldsUnicodeSpellings(activeWorktreeId, worktreePath)
  // Only a folding host re-resolves as listings arrive; other hosts keep a stable target.
  const listedDirCache = foldUnicode ? dirCache : NO_LISTED_DIRS
  return useMemo(
    () =>
      requested &&
      resolveListedRevealTarget(requested, displayRootPath ?? worktreePath ?? '', listedDirCache, {
        foldUnicode,
        loadingDirPaths
      }),
    [requested, displayRootPath, worktreePath, listedDirCache, loadingDirPaths, foldUnicode]
  )
}

type AppliedAncestors = { token: number; paths: Set<string>; kept: Set<string>; stopped: boolean }

/**
 * Returns the ancestors to expand that this request has not applied yet, or null once one of the
 * request's own ancestors (open when it began, or expanded by it) was closed: a listing arriving later
 * must not reopen the tree, so the request ends. Other folders opening or closing do not matter.
 */
export function useNewlyListedAncestors(
  gens: FileExplorerRevealGenerations
): (target: ListedRevealTarget, worktreeId: string) => string[] | null {
  const appliedRef = useRef<AppliedAncestors>({
    token: -1,
    paths: new Set(),
    kept: new Set(),
    stopped: false
  })
  return useCallback(
    (target, worktreeId) => {
      const expanded = useAppStore.getState().expandedDirs[worktreeId]
      const token = gens.expandToken()
      if (appliedRef.current.token !== token) {
        appliedRef.current = {
          token,
          paths: new Set(),
          kept: new Set(target.ancestorDirs.filter((path) => expanded?.has(path))),
          stopped: false
        }
      }
      const applied = appliedRef.current
      for (const open of [...applied.kept, ...applied.paths]) {
        if (!expanded?.has(open)) {
          applied.stopped = true
        }
      }
      if (applied.stopped) {
        return null
      }
      const fresh = target.ancestorDirs
        .slice(0, target.listedAncestorCount)
        .filter((path) => !applied.paths.has(path))
      fresh.forEach((path) => applied.paths.add(path))
      return fresh
    },
    [gens]
  )
}

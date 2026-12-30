import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { dirname, getRelativePathInsideRoot } from '@/lib/path'
import type { PendingExplorerReveal } from '@/store/slices/editor/explorer/explorer-dir-state'
import { getExplorerDisplayDepth } from './file-explorer-display-root'
import { FILE_EXPLORER_FULL_ROOT } from '../../../../../../shared/file-listing/file-explorer-display-root'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { isRevealTargetHidden, notifyHiddenInlineTarget } from './file-explorer-reveal-exclusions'
import { getRevealTarget } from './file-explorer-paths'
import { expandRevealAncestors, isRevealBehindHiddenFolder } from './file-explorer-reveal-ancestors'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { fileExplorerRevealDirToReadOn } from '../tree/file-explorer-dir-pages'
import { createRevealGenerations } from './file-explorer-reveal-generations'
import { useRevealTargetRead } from './use-reveal-target-read'

type UseFileExplorerRevealParams = {
  onRevealOutsideRoot?: () => void
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath?: string | null
  pendingExplorerReveal: PendingExplorerReveal | null
  clearPendingExplorerReveal: (expected: PendingExplorerReveal) => void
  expanded: Set<string>
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
  rootCache: DirCache | undefined
  rowProjection: FileExplorerRowProjection
  loadDir: (dirPath: string, depth: number, options?: { force?: boolean }) => Promise<boolean>
  loadMoreDir?: (dirPath: string) => Promise<void>
  setSelectedPath: (path: string | null) => void
  setFlashingPath: Dispatch<SetStateAction<string | null>>
  flashTimeoutRef: RefObject<number | null>
  virtualizer: Virtualizer<HTMLDivElement, Element>
}

/** Expands and selects reveal targets; explicit outside-scope requests restore full-root navigation. */
export function useFileExplorerReveal({
  onRevealOutsideRoot,
  activeWorktreeId,
  worktreePath,
  displayRootPath = worktreePath,
  pendingExplorerReveal,
  clearPendingExplorerReveal,
  expanded,
  dirCache,
  loadingDirPaths,
  rootCache,
  rowProjection,
  loadDir,
  loadMoreDir,
  setSelectedPath,
  setFlashingPath,
  flashTimeoutRef,
  virtualizer
}: UseFileExplorerRevealParams): () => void {
  const revealScrollFrameRef = useRef<number | null>(null)
  const revealScrollTimeoutRef = useRef<number | null>(null)

  const cancelRevealScroll = useCallback((): void => {
    if (revealScrollFrameRef.current !== null) {
      cancelAnimationFrame(revealScrollFrameRef.current)
      revealScrollFrameRef.current = null
    }
    if (revealScrollTimeoutRef.current !== null) {
      window.clearTimeout(revealScrollTimeoutRef.current)
      revealScrollTimeoutRef.current = null
    }
  }, [])

  const [gens] = useState(createRevealGenerations)
  const ensureTargetRead = useRevealTargetRead(gens, { dirCache, loadDir, worktreePath })
  // Layout effects run before the passive effects below, so a new context or request bumps first.
  useLayoutEffect(() => {
    gens.onContextChange()
    cancelRevealScroll()
    // Unmount ends expansion ownership too: no awaited continuation may start an ancestor read.
    return () => gens.onContextChange()
  }, [gens, worktreePath, activeWorktreeId, displayRootPath, cancelRevealScroll])
  useLayoutEffect(() => {
    gens.onRequestChange(pendingExplorerReveal)
    if (pendingExplorerReveal !== null) {
      cancelRevealScroll()
    }
  }, [gens, pendingExplorerReveal, cancelRevealScroll])

  const cancelRevealTimers = useCallback((): void => {
    cancelRevealScroll()
    if (flashTimeoutRef.current !== null) {
      window.clearTimeout(flashTimeoutRef.current)
      flashTimeoutRef.current = null
    }
  }, [cancelRevealScroll, flashTimeoutRef])

  const showGitIgnoredFiles = useAppStoreKey('settings', (s) => s?.showGitIgnoredFiles ?? true)
  // A settings save may finish after search handed off an inline edit, before its row arrived.
  const patterns = useAppStoreKey('settings', (s) => s?.fileExplorerExcludePatterns)
  const pendingPath = pendingExplorerReveal?.filePath
  const hiddenRevealTarget = useMemo(
    () => !!pendingPath && isRevealTargetHidden(pendingPath, worktreePath, patterns),
    [pendingPath, worktreePath, patterns]
  )
  const pendingRevealTarget = useMemo(() => {
    if (
      hiddenRevealTarget ||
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
    return getRevealTarget(
      displayRootPath ?? worktreePath,
      pendingExplorerReveal.filePath,
      showGitIgnoredFiles
    )
  }, [
    activeWorktreeId,
    hiddenRevealTarget,
    pendingExplorerReveal,
    worktreePath,
    displayRootPath,
    showGitIgnoredFiles
  ])

  useEffect(() => {
    if (!pendingExplorerReveal || !activeWorktreeId || !worktreePath) {
      return
    }

    if (pendingExplorerReveal.worktreeId !== activeWorktreeId) {
      return
    }
    if (hiddenRevealTarget) {
      if (useAppStore.getState().pendingExplorerReveal === pendingExplorerReveal) {
        clearPendingExplorerReveal(pendingExplorerReveal)
        if (pendingExplorerReveal.inlineAction) {
          notifyHiddenInlineTarget()
        }
      }
      return
    }
    if (
      getRelativePathInsideRoot(pendingExplorerReveal.filePath, worktreePath) !== null &&
      getRelativePathInsideRoot(pendingExplorerReveal.filePath, displayRootPath) === null
    ) {
      if (onRevealOutsideRoot) {
        onRevealOutsideRoot()
      } else {
        useAppStore
          .getState()
          .setExplorerDisplayRootForWorktree(activeWorktreeId, FILE_EXPLORER_FULL_ROOT)
      }
      return
    }
    if (!pendingRevealTarget) {
      clearPendingExplorerReveal(pendingExplorerReveal)
      return
    }
    const { ancestorDirs } = pendingRevealTarget

    expandRevealAncestors(activeWorktreeId, ancestorDirs)

    const expandToken = gens.expandToken()
    void (async () => {
      const rootLoaded = await loadDir(
        displayRootPath ?? worktreePath,
        getExplorerDisplayDepth(worktreePath, displayRootPath) - 1
      )
      if (!rootLoaded || !gens.isExpandCurrent(expandToken)) {
        return
      }

      for (const dirPath of ancestorDirs) {
        const ancestorLoaded = await loadDir(
          dirPath,
          getExplorerDisplayDepth(worktreePath, dirPath) - 1
        )
        if (!ancestorLoaded || !gens.isExpandCurrent(expandToken)) {
          return
        }
      }
    })()
  }, [
    activeWorktreeId,
    clearPendingExplorerReveal,
    gens,
    hiddenRevealTarget,
    loadDir,
    pendingExplorerReveal,
    pendingRevealTarget,
    onRevealOutsideRoot,
    worktreePath,
    displayRootPath
  ])

  const isRevealHidden = isRevealBehindHiddenFolder(
    pendingRevealTarget?.ancestorDirs ?? [],
    expanded,
    dirCache,
    loadingDirPaths,
    rowProjection
  )
  useEffect(() => {
    // Waiting for a row that never comes would block every later reveal.
    if (isRevealHidden && pendingExplorerReveal) {
      clearPendingExplorerReveal(pendingExplorerReveal)
    }
  }, [clearPendingExplorerReveal, isRevealHidden, pendingExplorerReveal])

  useEffect(() => {
    if (
      !pendingExplorerReveal ||
      !activeWorktreeId ||
      pendingExplorerReveal.worktreeId !== activeWorktreeId ||
      !worktreePath ||
      !pendingRevealTarget ||
      (pendingExplorerReveal.inlineAction &&
        useAppStore.getState().pendingExplorerReveal !== pendingExplorerReveal)
    ) {
      return
    }

    const { targetPath, ancestorDirs } = pendingRevealTarget
    const parentDirPath = ancestorDirs.at(-1) ?? displayRootPath ?? worktreePath
    const parentDirCache = dirCache[parentDirPath]
    const missingExpandedAncestor = ancestorDirs.find((dirPath) => !expanded.has(dirPath))
    const missingAncestor = ancestorDirs.find((dirPath) => !rowProjection.hasPath(dirPath))
    const rootStillLoading = !rootCache || loadingDirPaths.has(displayRootPath ?? worktreePath)
    const parentDirStillLoading =
      parentDirPath === (displayRootPath ?? worktreePath)
        ? rootStillLoading
        : !parentDirCache || loadingDirPaths.has(parentDirPath)

    if (
      !rootStillLoading &&
      (rootCache?.error ||
        parentDirCache?.error ||
        ancestorDirs.some((path) => dirCache[path]?.error))
    ) {
      clearPendingExplorerReveal(pendingExplorerReveal)
      return
    }
    const readOn = loadMoreDir
      ? fileExplorerRevealDirToReadOn(dirCache, rowProjection, [...ancestorDirs, targetPath])
      : null
    if (readOn !== null) {
      if (!loadingDirPaths.has(readOn)) {
        void loadMoreDir?.(readOn)
      }
      return
    }
    if (pendingExplorerReveal.inlineAction && missingAncestor && !missingExpandedAncestor) {
      const parent = dirname(missingAncestor)
      if (dirCache[parent] && !loadingDirPaths.has(parent)) {
        clearPendingExplorerReveal(pendingExplorerReveal)
        return
      }
    }
    if (rootStillLoading || missingExpandedAncestor || missingAncestor || parentDirStillLoading) {
      return
    }

    const targetRow = rowProjection.getRowByPath(targetPath)
    if (
      !targetRow &&
      pendingExplorerReveal.flash === false &&
      !ensureTargetRead(parentDirPath, targetPath)
    ) {
      return
    }
    const fallbackPath = rowProjection.hasPath(parentDirPath) ? parentDirPath : null
    const revealPath = targetRow ? targetPath : fallbackPath
    if (!revealPath) {
      clearPendingExplorerReveal(pendingExplorerReveal)
      return
    }

    const { inlineAction } = pendingExplorerReveal
    clearPendingExplorerReveal(pendingExplorerReveal)
    setSelectedPath(revealPath)
    if (
      inlineAction &&
      targetRow &&
      normalizeRuntimePathForComparison(targetRow.path) ===
        normalizeRuntimePathForComparison(pendingExplorerReveal.filePath)
    ) {
      inlineAction.run(targetRow)
    }

    // Manual reveals flash; automatic tab-switch reveals stay quiet.
    if (pendingExplorerReveal.flash !== false) {
      setFlashingPath(revealPath)
      if (flashTimeoutRef.current !== null) {
        window.clearTimeout(flashTimeoutRef.current)
      }
      flashTimeoutRef.current = window.setTimeout(() => {
        setFlashingPath((current) => (current === revealPath ? null : current))
        flashTimeoutRef.current = null
      }, 2000)
    }

    cancelRevealScroll()
    // The request's own clear above keeps this token; a new context or request does not.
    const scrollToken = gens.scrollToken()
    revealScrollFrameRef.current = requestAnimationFrame(() => {
      revealScrollFrameRef.current = null
      if (!gens.isScrollCurrent(scrollToken)) {
        return
      }
      revealScrollTimeoutRef.current = window.setTimeout(() => {
        revealScrollTimeoutRef.current = null
        if (!gens.isScrollCurrent(scrollToken)) {
          return
        }
        const targetIndex = rowProjection.getIndexByPath(revealPath)
        if (targetIndex !== null) {
          virtualizer.scrollToIndex(targetIndex, { align: 'center' })
        }
      }, 0)
    })
  }, [
    activeWorktreeId,
    cancelRevealScroll,
    clearPendingExplorerReveal,
    dirCache,
    ensureTargetRead,
    expanded,
    gens,
    loadMoreDir,
    loadingDirPaths,
    pendingExplorerReveal,
    pendingRevealTarget,
    rowProjection,
    rootCache,
    setFlashingPath,
    setSelectedPath,
    flashTimeoutRef,
    virtualizer,
    worktreePath,
    displayRootPath
  ])

  return cancelRevealTimers
}

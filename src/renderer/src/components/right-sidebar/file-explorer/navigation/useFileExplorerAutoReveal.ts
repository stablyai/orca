import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { getRelativePathInsideRoot } from '@/lib/path'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { NON_ASCII } from '../../../../../../shared/quick-open/quick-open-path-search'

type UseFileExplorerAutoRevealParams = {
  activeFileId: string | null
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath?: string | null
  pendingExplorerReveal: { worktreeId: string; filePath: string; requestId: number } | null
  hasNameFilterQuery: boolean
  rowProjection: FileExplorerRowProjection
  selectedPath: string | null
  setSelectedPath: (path: string | null) => void
  virtualizer: Virtualizer<HTMLDivElement, Element>
}

// Unstaged/staged diffs show one working-tree file; combined, branch and commit diffs show other content.
function showsWorktreeFile(file: OpenFile, statusEntries: readonly GitStatusEntry[]): boolean {
  if (file.mode !== 'diff') {
    return file.mode === 'edit' || file.mode === 'markdown-preview'
  }
  return (
    (file.diffSource === 'unstaged' || file.diffSource === 'staged') &&
    !isMissingFromWorktree(file.relativePath, statusEntries)
  )
}

// A deletion or rename away, staged or not, leaves no tree row unless the working tree has the path again.
function isMissingFromWorktree(
  relativePath: string,
  statusEntries: readonly GitStatusEntry[]
): boolean {
  const pathLeft = statusEntries.some(
    (entry) =>
      (entry.path === relativePath && entry.status === 'deleted') ||
      (entry.oldPath === relativePath && entry.status === 'renamed')
  )
  const pathBackInWorktree = statusEntries.some(
    (entry) => entry.path === relativePath && entry.area !== 'staged' && entry.status !== 'deleted'
  )
  return pathLeft && !pathBackInWorktree
}

/** Follow active editor files without flashing; expand collapsed ancestors through the reveal machinery. */
export function useFileExplorerAutoReveal({
  activeFileId,
  activeWorktreeId,
  worktreePath,
  displayRootPath = worktreePath,
  pendingExplorerReveal,
  hasNameFilterQuery,
  rowProjection,
  selectedPath,
  setSelectedPath,
  virtualizer
}: UseFileExplorerAutoRevealParams): void {
  const prevActiveFileIdRef = useRef<string | null>(null)
  const realTreeRevealedFileIdRef = useRef<string | null>(null)
  const handledSelectionRef = useRef<string | null>(null)
  const scrollFrameRef = useRef<number | null>(null)

  const cancelScrollFrame = useCallback((): void => {
    if (scrollFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(scrollFrameRef.current)
    scrollFrameRef.current = null
  }, [])

  useEffect(() => cancelScrollFrame, [cancelScrollFrame])

  // A scroll queued for one tree must not land on another tree's rows.
  const scrollGenerationRef = useRef(0)
  useLayoutEffect(() => {
    scrollGenerationRef.current++
    cancelScrollFrame()
  }, [worktreePath, activeWorktreeId, displayRootPath, hasNameFilterQuery, cancelScrollFrame])

  useEffect(() => {
    const realTreeVisible = Boolean(worktreePath) && !hasNameFilterQuery
    if (!realTreeVisible) {
      cancelScrollFrame()
    }
    // Why: a file handled among name-filter rows is revealed in the real tree once the filter clears.
    // A hidden tree leaves it unhandled, unless a kept name filter would be cleared by that reveal.
    const sameActiveFile = activeFileId === prevActiveFileIdRef.current
    if (sameActiveFile) {
      if (!realTreeVisible || realTreeRevealedFileIdRef.current === activeFileId) {
        return
      }
    } else if (!worktreePath && !hasNameFilterQuery) {
      prevActiveFileIdRef.current = null
      return
    } else {
      handledSelectionRef.current = selectedPath
    }
    prevActiveFileIdRef.current = activeFileId
    realTreeRevealedFileIdRef.current = realTreeVisible ? activeFileId : null

    if (!activeFileId || !activeWorktreeId || !worktreePath) {
      return
    }

    // Don't override a pending manual reveal (e.g. from Source Control "Reveal in Explorer")
    if (pendingExplorerReveal) {
      return
    }

    const { openFiles, gitStatusByWorktree } = useAppStore.getState()
    const activeFile = openFiles.find((f) => f.id === activeFileId)
    if (
      !activeFile ||
      activeFile.worktreeId !== activeWorktreeId ||
      !showsWorktreeFile(activeFile, gitStatusByWorktree[activeWorktreeId] ?? [])
    ) {
      return
    }

    const filePath = activeFile.filePath
    if (getRelativePathInsideRoot(filePath, displayRootPath) === null) {
      return
    }
    const listedPath = rowProjection.resolveListedPath(filePath, {
      foldUnicode:
        NON_ASCII.test(filePath) &&
        worktreeHostFoldsUnicodeSpellings(activeWorktreeId, worktreePath)
    })
    // Why: after the name filter clears, keep a row the user selected since the file was handled.
    if (
      sameActiveFile &&
      selectedPath !== (listedPath ?? filePath) &&
      selectedPath !== handledSelectionRef.current
    ) {
      return
    }

    if (listedPath !== null) {
      setSelectedPath(listedPath)
      handledSelectionRef.current = listedPath
      const targetIndex = rowProjection.getIndexByPath(listedPath)
      if (targetIndex !== null) {
        cancelScrollFrame()
        const scrollGeneration = scrollGenerationRef.current
        scrollFrameRef.current = requestAnimationFrame(() => {
          scrollFrameRef.current = null
          if (scrollGenerationRef.current === scrollGeneration) {
            virtualizer.scrollToIndex(targetIndex, { align: 'auto' })
          }
        })
      }
    } else {
      // Queuing the reveal expands the real tree and clears a name filter, so it is handled.
      realTreeRevealedFileIdRef.current = activeFileId
      useAppStore.setState({
        pendingExplorerReveal: {
          worktreeId: activeWorktreeId,
          filePath,
          requestId: Date.now(),
          flash: false
        }
      })
    }
  }, [
    activeFileId,
    activeWorktreeId,
    cancelScrollFrame,
    worktreePath,
    displayRootPath,
    pendingExplorerReveal,
    hasNameFilterQuery,
    rowProjection,
    selectedPath,
    setSelectedPath,
    virtualizer
  ])
}

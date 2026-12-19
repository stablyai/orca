import type { RefObject } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { DirCache } from '../tree/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { bindFileExplorerScrollHover } from '../../file-explorer-scroll-hover'
import { useFileExplorerAutoReveal } from '../navigation/useFileExplorerAutoReveal'
import { useFileExplorerReveal } from '../navigation/useFileExplorerReveal'
import { appStoreActions } from '@/store/actions'

const estimateFileExplorerRowHeight = (): number => 26

type UseFileExplorerRowScrollingParams = {
  visibleRowCount: number
  inlineInputIndex: number
  rowProjection: FileExplorerRowProjection
  scrollRef: RefObject<HTMLDivElement | null>
  onRevealOutsideRoot?: () => void
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath?: string | null
  expanded: Set<string>
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
  rootCache: DirCache | undefined
  loadDir: (dirPath: string, depth: number, options?: { force?: boolean }) => Promise<boolean>
  loadMoreDir?: (dirPath: string) => Promise<void>
  selectedPath: string | null
  setSelectedPath: (path: string | null) => void
  activeFileId: string | null
  hasNameFilterQuery: boolean
}

type UseFileExplorerRowScrollingResult = {
  virtualizer: Virtualizer<HTMLDivElement, Element>
  scrollToIndex: (index: number) => void
  flashingPath: string | null
  cancelRevealTimers: () => void
  explorerShellRef: RefObject<HTMLDivElement | null>
  setExplorerShellRef: (node: HTMLDivElement | null) => void
}

export function useFileExplorerRowScrolling({
  onRevealOutsideRoot,
  visibleRowCount,
  inlineInputIndex,
  rowProjection,
  scrollRef,
  activeWorktreeId,
  worktreePath,
  displayRootPath = worktreePath,
  expanded,
  dirCache,
  loadingDirPaths,
  rootCache,
  loadDir,
  loadMoreDir,
  selectedPath,
  setSelectedPath,
  activeFileId,
  hasNameFilterQuery
}: UseFileExplorerRowScrollingParams): UseFileExplorerRowScrollingResult {
  const pendingExplorerReveal = useAppStoreKey('pendingExplorerReveal')
  const clearPendingExplorerReveal = appStoreActions.clearPendingExplorerReveal
  const [flashingPath, setFlashingPath] = useState<string | null>(null)
  /** Include the scrollbar, which is outside Radix’s viewport. */
  const explorerShellRef = useRef<HTMLDivElement | null>(null)
  const flashTimeoutRef = useRef<number | null>(null)

  const totalCount = visibleRowCount + (inlineInputIndex >= 0 ? 1 : 0)
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getItemKey = useCallback(
    (index: number) => {
      if (inlineInputIndex >= 0) {
        if (index === inlineInputIndex) {
          return '__inline_input__'
        }
        const rowIndex = index > inlineInputIndex ? index - 1 : index
        return rowProjection.getRowAtIndex(rowIndex)?.path ?? `__fallback_${index}`
      }
      return rowProjection.getRowAtIndex(index)?.path ?? `__fallback_${index}`
    },
    [inlineInputIndex, rowProjection]
  )

  const virtualizer = useVirtualizer({
    count: totalCount,
    getScrollElement,
    estimateSize: estimateFileExplorerRowHeight,
    overscan: 10,
    getItemKey,
    useFlushSync: false
  })

  const cancelRevealTimers = useFileExplorerReveal({
    onRevealOutsideRoot,
    activeWorktreeId,
    worktreePath,
    displayRootPath,
    pendingExplorerReveal,
    clearPendingExplorerReveal,
    expanded,
    dirCache,
    loadingDirPaths,
    rootCache: displayRootPath ? dirCache[displayRootPath] : rootCache,
    rowProjection,
    loadDir,
    loadMoreDir,
    setSelectedPath,
    setFlashingPath,
    flashTimeoutRef,
    virtualizer
  })
  const setExplorerShellRef = useCallback(
    (node: HTMLDivElement | null): void => {
      explorerShellRef.current = node
      if (node !== null) {
        return
      }
      // Cancel shell-owned reveal timers on detach rather than passive unmount cleanup.
      cancelRevealTimers()
    },
    [cancelRevealTimers]
  )

  useFileExplorerAutoReveal({
    activeFileId,
    activeWorktreeId,
    worktreePath,
    displayRootPath,
    pendingExplorerReveal,
    hasNameFilterQuery,
    rowProjection,
    selectedPath,
    setSelectedPath,
    virtualizer
  })

  useEffect(() => {
    if (inlineInputIndex >= 0) {
      virtualizer.scrollToIndex(inlineInputIndex, { align: 'auto' })
    }
  }, [inlineInputIndex, virtualizer])

  // Why: the viewport ref is filled by the child ScrollArea before this effect.
  useEffect(() => {
    const container = scrollRef.current
    if (!container) {
      return
    }
    return bindFileExplorerScrollHover(container)
  }, [scrollRef, worktreePath])

  const scrollToIndex = useCallback(
    (index: number) => {
      virtualizer.scrollToIndex(index, { align: 'auto' })
    },
    [virtualizer]
  )

  return {
    virtualizer,
    scrollToIndex,
    flashingPath,
    explorerShellRef,
    setExplorerShellRef,
    cancelRevealTimers
  }
}

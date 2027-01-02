import type { RefObject } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  observeElementOffset,
  useVirtualizer,
  type Range,
  type Virtualizer
} from '@tanstack/react-virtual'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { extractPinnedVirtualRange } from '@/lib/list-interaction/pinned-virtual-range'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { useFileExplorerAutoReveal } from '../navigation/useFileExplorerAutoReveal'
import { useFileExplorerReveal } from '../navigation/useFileExplorerReveal'
import { appStoreActions } from '@/store/actions'

const FILE_EXPLORER_ROW_HEIGHT = 26
const estimateFileExplorerRowHeight = (): number => FILE_EXPLORER_ROW_HEIGHT

const observeFileExplorerScrollOffset: typeof observeElementOffset = (instance, cb) => {
  if (instance.scrollElement) {
    cb(instance.scrollElement.scrollTop, false)
  }
  return observeElementOffset(instance, cb)
}

type UseFileExplorerRowScrollingParams = {
  visibleRowCount: number
  inlineInputIndex: number
  renamePath?: string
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
  getPageSize: () => number | undefined
  followOpenedLink: (path: string) => void
  flashingPath: string | null
  cancelRevealTimers: () => void
  explorerShellRef: RefObject<HTMLDivElement | null>
  setExplorerShellRef: (node: HTMLDivElement | null) => void
}

export function useFileExplorerRowScrolling({
  onRevealOutsideRoot,
  visibleRowCount,
  inlineInputIndex,
  renamePath,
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
      if (index === inlineInputIndex) {
        return '__inline_input__'
      }
      const rowIndex = inlineInputIndex >= 0 && index > inlineInputIndex ? index - 1 : index
      const row = rowProjection.getRowAtIndex(rowIndex)
      return row?.segments?.[0].path ?? row?.path ?? `__fallback_${index}`
    },
    [inlineInputIndex, rowProjection]
  )

  const editIndex = renamePath ? (rowProjection.getIndexByPath(renamePath) ?? -1) : inlineInputIndex
  // Why: an unmounted name field loses its text without a blur, then takes the keyboard when it returns.
  const rangeExtractor = useCallback(
    (range: Range) => extractPinnedVirtualRange(range, [editIndex]),
    [editIndex]
  )
  const virtualizer = useVirtualizer({
    count: totalCount,
    getScrollElement,
    observeElementOffset: observeFileExplorerScrollOffset,
    estimateSize: estimateFileExplorerRowHeight,
    // Keep the tree's vertical inset in the same coordinates as scrollToIndex.
    paddingStart: 8,
    paddingEnd: 8,
    overscan: 10,
    rangeExtractor,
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

  // Splitting a compact path can move the rename field below the viewport.
  useEffect(() => {
    if (editIndex >= 0) {
      virtualizer.scrollToIndex(editIndex, { align: 'auto' })
    }
  }, [editIndex, virtualizer])

  const scrollToIndex = useCallback(
    (index: number) => {
      virtualizer.scrollToIndex(index, { align: 'auto' })
    },
    [virtualizer]
  )
  const getPageSize = useCallback(() => {
    const viewportHeight = scrollRef.current?.clientHeight ?? 0
    return viewportHeight > 0
      ? Math.max(1, Math.floor(viewportHeight / FILE_EXPLORER_ROW_HEIGHT))
      : undefined
  }, [scrollRef])

  // Opening a folder link sorts it with the folders, which can move the clicked row out of view.
  const [openedLink, setOpenedLink] = useState<{ path: string } | null>(null)
  const followedLinkRef = useRef(openedLink)
  const followOpenedLink = useCallback((path: string) => setOpenedLink({ path }), [])
  useEffect(() => {
    if (openedLink === null || openedLink === followedLinkRef.current) {
      return
    }
    // Set together with the row's move, so only that commit may scroll.
    followedLinkRef.current = openedLink
    const index = rowProjection.getIndexByPath(openedLink.path)
    if (index === null || selectedPath !== openedLink.path) {
      return
    }
    virtualizer.scrollToIndex(index, { align: 'auto' })
    // A focused row that leaves the rendered range drops focus, and arrow keys with it.
    if (document.activeElement === document.body) {
      scrollRef.current?.focus()
    }
  }, [openedLink, rowProjection, scrollRef, selectedPath, virtualizer])

  return {
    virtualizer,
    scrollToIndex,
    getPageSize,
    followOpenedLink,
    flashingPath,
    explorerShellRef,
    setExplorerShellRef,
    cancelRevealTimers
  }
}

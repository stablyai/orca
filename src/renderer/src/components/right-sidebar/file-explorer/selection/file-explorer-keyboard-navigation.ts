import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'

type NavigationKey =
  | 'ArrowDown'
  | 'ArrowUp'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'Home'
  | 'End'
  | 'PageUp'
  | 'PageDown'

type ResolvedNavigation =
  | { type: 'move'; targetIndex: number }
  | { type: 'toggle-expand'; currentIndex: number; dirPath: string }
  | { type: 'toggle-collapse'; currentIndex: number; dirPath: string }
  | { type: 'no-op' }
  | { type: 'unhandled' }

export type SelectionMode = 'replace' | 'toggle' | 'range' | 'additive-range'

function resolvePageSize(total: number, viewportPageSize: number | undefined): number {
  if (
    viewportPageSize !== undefined &&
    Number.isFinite(viewportPageSize) &&
    viewportPageSize >= 1
  ) {
    return Math.floor(viewportPageSize)
  }
  return Math.max(1, Math.floor(total / 10))
}

/** Use visible tree order; Left/Right collapse/expand or navigate parent/child, with Home/End/Page keys for larger jumps. */
function resolveFileExplorerNavigationTarget(args: {
  key: NavigationKey
  currentIndex: number | null
  rowProjection: FileExplorerRowProjection
  total: number
  isExpanded: (path: string) => boolean
  pageSize?: number
}): ResolvedNavigation {
  const { key, currentIndex, rowProjection, total, isExpanded } = args
  if (total === 0) {
    return { type: 'no-op' }
  }

  if (currentIndex === null) {
    if (key === 'ArrowDown' || key === 'Home' || key === 'PageDown') {
      return { type: 'move', targetIndex: 0 }
    }
    if (key === 'ArrowUp' || key === 'End' || key === 'PageUp') {
      return { type: 'move', targetIndex: total - 1 }
    }
    return { type: 'unhandled' }
  }

  switch (key) {
    case 'ArrowDown':
      return { type: 'move', targetIndex: Math.min(total - 1, currentIndex + 1) }
    case 'ArrowUp':
      return { type: 'move', targetIndex: Math.max(0, currentIndex - 1) }
    case 'Home':
      return { type: 'move', targetIndex: 0 }
    case 'End':
      return { type: 'move', targetIndex: total - 1 }
    case 'PageDown': {
      const pageSize = resolvePageSize(total, args.pageSize)
      return { type: 'move', targetIndex: Math.min(total - 1, currentIndex + pageSize) }
    }
    case 'PageUp': {
      const pageSize = resolvePageSize(total, args.pageSize)
      return { type: 'move', targetIndex: Math.max(0, currentIndex - pageSize) }
    }
    case 'ArrowRight': {
      const node = rowProjection.getRowAtIndex(currentIndex)
      if (!node || !node.isDirectory) {
        return { type: 'move', targetIndex: currentIndex }
      }
      if (!isExpanded(node.path)) {
        return { type: 'toggle-expand', currentIndex, dirPath: node.path }
      }
      const firstChild = rowProjection.getFirstChildIndex(currentIndex)
      return { type: 'move', targetIndex: firstChild ?? currentIndex }
    }
    case 'ArrowLeft': {
      const node = rowProjection.getRowAtIndex(currentIndex)
      if (!node) {
        return { type: 'no-op' }
      }
      if (node.isDirectory && isExpanded(node.path)) {
        return { type: 'toggle-collapse', currentIndex, dirPath: node.path }
      }
      const parent = rowProjection.getParentIndex(currentIndex)
      if (parent === null) {
        return { type: 'no-op' }
      }
      return { type: 'move', targetIndex: parent }
    }
  }
}

const NAVIGATION_KEY_SET: Record<NavigationKey, true> = {
  ArrowDown: true,
  ArrowUp: true,
  ArrowLeft: true,
  ArrowRight: true,
  Home: true,
  End: true,
  PageUp: true,
  PageDown: true
}

export function isNavigationKey(key: string): key is NavigationKey {
  return key in NAVIGATION_KEY_SET
}

type NavigationHandlers = {
  moveSelection: (targetPath: string, mode: SelectionMode) => void
  toggleDir: (worktreeId: string, dirPath: string) => void
  scrollToIndex: (index: number) => void
  focusRowAtIndex: (index: number) => void
}

type NavigationContext = {
  rowProjection: FileExplorerRowProjection
  activeWorktreeId: string | null
  selectedNode: TreeNode | null
  /** Row index before a move; the moved row is missing until its folder is read again. */
  findMovedSelectionIndex: () => number | null
  isExpanded: (path: string) => boolean
  canToggleDirectories?: boolean
  findFocusedIndex: () => number | null
  getPageSize?: () => number | undefined
  handlers: NavigationHandlers
}

/** Move/reveal selection or toggle a directory; return whether the key was handled. */
export function applyFileExplorerNavigation(ctx: NavigationContext, e: KeyboardEvent): boolean {
  if (e.altKey || e.metaKey || e.ctrlKey) {
    return false
  }
  if (!isNavigationKey(e.key)) {
    return false
  }
  const focusedButton = document.activeElement
  if (focusedButton instanceof HTMLElement && focusedButton.dataset.compactPath && !e.shiftKey) {
    const next =
      e.key === 'ArrowLeft'
        ? focusedButton.previousElementSibling
        : e.key === 'ArrowRight'
          ? focusedButton.nextElementSibling
          : null
    if (next instanceof HTMLButtonElement && next.dataset.compactPath) {
      e.preventDefault()
      e.stopPropagation()
      ctx.handlers.moveSelection(next.dataset.compactPath, 'replace')
      next.focus({ preventScroll: true })
      return true
    }
  }

  const total = ctx.rowProjection.getVisibleCount()
  const focusedIndex = ctx.findFocusedIndex()
  const activePath = ctx.selectedNode?.path ?? null
  const activeIndex = activePath ? (ctx.rowProjection.getIndexByPath(activePath) ?? null) : null
  // Left/Right act on the row itself, and the old place can now hold another row.
  const movedIndex =
    e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? null : ctx.findMovedSelectionIndex()
  const listedIndex = focusedIndex ?? activeIndex ?? movedIndex
  const currentIndex = listedIndex === null ? null : Math.min(listedIndex, total - 1)

  // Only read viewport height for page keys to avoid layout reads on arrow navigation.
  const pageSize = e.key === 'PageDown' || e.key === 'PageUp' ? ctx.getPageSize?.() : undefined
  const resolved = resolveFileExplorerNavigationTarget({
    key: e.key,
    currentIndex,
    rowProjection: ctx.rowProjection,
    total,
    isExpanded: ctx.isExpanded,
    pageSize
  })

  if (resolved.type === 'unhandled' || resolved.type === 'no-op') {
    return false
  }

  if (resolved.type === 'toggle-expand' || resolved.type === 'toggle-collapse') {
    e.preventDefault()
    e.stopPropagation()
    // Projected/transient trees may disable changes to persisted expansion state.
    if (ctx.activeWorktreeId && ctx.canToggleDirectories !== false) {
      ctx.handlers.toggleDir(ctx.activeWorktreeId, resolved.dirPath)
    }
    return true
  }

  const targetNode = ctx.rowProjection.getRowAtIndex(resolved.targetIndex)
  if (!targetNode) {
    return false
  }

  e.preventDefault()
  e.stopPropagation()

  // Match tree selection conventions: bare arrows replace, Shift+arrows extend from the anchor.
  const mode: SelectionMode = e.shiftKey && currentIndex !== null ? 'range' : 'replace'
  ctx.handlers.moveSelection(targetNode.path, mode)

  // Scroll before focusing so large virtualized jumps (PageDown/End) mount the target row without losing explorer focus.
  ctx.handlers.scrollToIndex(resolved.targetIndex)
  ctx.handlers.focusRowAtIndex(resolved.targetIndex)
  return true
}

const PENDING_FOCUS_TIMEOUT_MS = 300

/** Focuses a virtualized explorer row immediately if mounted, or holds focus in the shell until it mounts. */
export function createFileExplorerRowFocusController(
  getContainer: () => HTMLDivElement | null,
  focusInExplorer: () => boolean
): { focusRowAtIndex: (index: number) => void; cancel: () => void } {
  let pendingCleanup: (() => void) | null = null
  const cancel = (): void => {
    pendingCleanup?.()
    pendingCleanup = null
  }

  const focusMountedRow = (index: number): boolean => {
    const wrapper = getContainer()?.querySelector<HTMLElement>(`[data-index="${index}"]`)
    const button =
      wrapper?.querySelector<HTMLButtonElement>('[data-compact-tail]') ??
      wrapper?.querySelector<HTMLButtonElement>('button')
    if (!button) {
      return false
    }
    button.focus({ preventScroll: true })
    return document.activeElement === button
  }

  const focusRowAtIndex = (index: number): void => {
    cancel()
    if (focusMountedRow(index)) {
      return
    }
    const container = getContainer()
    if (!container) {
      return
    }
    // Keep focus inside the explorer shell while a virtualized jump unmounts the previous row.
    if (!container.hasAttribute('tabindex')) {
      container.tabIndex = -1
    }
    container.focus({ preventScroll: true })

    let rafId = 0
    const tryFocus = (): void => {
      if (!focusInExplorer() || focusMountedRow(index)) {
        cancel()
      }
    }
    const observer = new MutationObserver(tryFocus)
    observer.observe(container, { childList: true, subtree: true })
    const timeoutId = window.setTimeout(cancel, PENDING_FOCUS_TIMEOUT_MS)
    rafId = requestAnimationFrame(() => {
      rafId = 0
      tryFocus()
    })
    pendingCleanup = () => {
      observer.disconnect()
      window.clearTimeout(timeoutId)
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }
  }

  return { focusRowAtIndex, cancel }
}

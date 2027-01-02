import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import {
  createFileExplorerRowFocusController,
  isNavigationKey
} from './file-explorer-keyboard-navigation'

const LATE_PANE_FOCUS_MS = 1000
const MENU_ROW = '[data-file-explorer-row][data-state="open"]'
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"]'
// A click inside an embedded page never reaches this document.
const CLICKED_PAGE = 'webview:hover, iframe:hover'

type KeptListFocus = { isActive: () => boolean; stop: () => void; stopSoon: () => void }

/** The tab shown in place of a deleted file takes focus; gives it back until the user acts. */
function keepListFocus(getList: () => HTMLElement | null, focusRow: () => void): KeptListFocus {
  // The key press that asked for the delete still has to pass these listeners.
  const startedAt = performance.now()
  let stopped = false
  let stopTimer: number | undefined
  const isInList = (target: EventTarget | null): target is HTMLElement =>
    target instanceof HTMLElement && getList()?.contains(target) === true
  const isOverlay = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest(OVERLAY) !== null
  // An embedded page fires no focusin here, so this looks at what the list lost focus to.
  const onFocusOut = ({ target }: FocusEvent): void => {
    if (!isInList(target)) {
      return
    }
    window.setTimeout(() => {
      const active = document.activeElement
      if (stopped || isInList(active) || isOverlay(active)) {
        return
      }
      if (active?.matches(CLICKED_PAGE)) {
        stop()
      } else if (target.isConnected) {
        target.focus({ preventScroll: true })
      } else if (active === document.body) {
        // The row was deleted or scrolled out of view; the list keeps the keyboard where it is.
        getList()?.focus({ preventScroll: true })
      } else {
        focusRow()
      }
    })
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const staysInList =
      event.timeStamp < startedAt ||
      (isInList(event.target) && (event.repeat || isNavigationKey(event.key)))
    if (!staysInList && !isOverlay(event.target)) {
      stop()
    }
  }
  const onPointerDown = (event: PointerEvent): void => {
    if (!isOverlay(event.target)) {
      stop()
    }
  }
  const stop = (): void => {
    stopped = true
    window.clearTimeout(stopTimer)
    document.removeEventListener('focusout', onFocusOut, true)
    document.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
  }
  document.addEventListener('focusout', onFocusOut, true)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('pointerdown', onPointerDown, true)
  // A pane that loads its file first takes focus after the delete is done.
  const stopSoon = (): void => {
    if (!stopped) {
      window.clearTimeout(stopTimer)
      stopTimer = window.setTimeout(stop, LATE_PANE_FOCUS_MS)
    }
  }
  return { isActive: () => !stopped, stop, stopSoon }
}

/** Wraps a delete so the row that takes the place of the deleted ones gets the keyboard. */
export function useDeletedRowFocus({
  containerRef,
  rowProjection,
  activeWorktreeId,
  scrollToIndex,
  requestDeleteAll
}: {
  containerRef: RefObject<HTMLDivElement | null>
  rowProjection: FileExplorerRowProjection
  activeWorktreeId: string | null
  scrollToIndex: (index: number) => void
  requestDeleteAll: (nodes: TreeNode[], returnFocus?: () => void) => Promise<void>
}): (nodes: TreeNode[]) => void {
  const deletingRef = useRef<{ worktreeId: string | null; paths: string[]; index: number } | null>(
    null
  )
  const rowProjectionRef = useRef(rowProjection)
  const keptFocusRef = useRef<KeptListFocus | null>(null)
  const pendingDeletesRef = useRef({ count: 0 })

  const focusRow = useCallback(
    (deletedIndex: number) => {
      const lastIndex = rowProjectionRef.current.getVisibleCount() - 1
      if (lastIndex >= 0) {
        const index = Math.min(deletedIndex, lastIndex)
        // The first deleted row can be outside the drawn rows.
        scrollToIndex(index)
        createFileExplorerRowFocusController(
          () => containerRef.current,
          () => containerRef.current?.contains(document.activeElement) === true
        ).focusRowAtIndex(index)
      }
    },
    [containerRef, scrollToIndex]
  )

  useEffect(
    () => () => {
      keptFocusRef.current?.stop()
      // A slow delete in the workspace just left must not hold the next one's focus.
      pendingDeletesRef.current = { count: 0 }
    },
    [activeWorktreeId]
  )

  useLayoutEffect(() => {
    rowProjectionRef.current = rowProjection
    const deleting = deletingRef.current
    if (!deleting) {
      return
    }
    if (deleting.worktreeId !== activeWorktreeId) {
      deletingRef.current = null
      return
    }
    if (deleting.paths.some((path) => rowProjection.hasPath(path))) {
      return
    }
    deletingRef.current = null
    const active = document.activeElement
    // After a press, for example on the scrollbar, the shell has focus because of the user.
    const heldInShell = active === containerRef.current && keptFocusRef.current?.isActive()
    if (active === document.body || heldInShell) {
      focusRow(deleting.index)
    }
  }, [activeWorktreeId, containerRef, focusRow, rowProjection])

  return useCallback(
    (nodes) => {
      const paths = nodes.map((node) => node.path)
      const indexes = paths.flatMap((path) => rowProjection.getIndexByPath(path) ?? [])
      const list = containerRef.current
      const active = document.activeElement
      const row =
        list?.querySelector<HTMLElement>(MENU_ROW) ??
        (active instanceof HTMLElement && list?.contains(active) ? active : null)
      const index = indexes.length > 0 ? Math.min(...indexes) : null
      keptFocusRef.current?.stop()
      deletingRef.current = null
      let keptFocus: KeptListFocus | null = null
      if (index !== null) {
        deletingRef.current = { worktreeId: activeWorktreeId, paths, index }
        keptFocus = keepListFocus(
          () => containerRef.current,
          () => focusRow(index)
        )
        keptFocusRef.current = keptFocus
      }
      const returnFocus = (): void => {
        if (row?.isConnected) {
          row.focus({ preventScroll: true })
        } else if (index !== null && keptFocus?.isActive()) {
          // The delete can finish before the dialog has faded out.
          focusRow(index)
        }
      }
      const pending = pendingDeletesRef.current
      pending.count += 1
      // Also after a failed or cancelled delete, whose rows stay.
      void requestDeleteAll(nodes, returnFocus).finally(() => {
        pending.count -= 1
        if (pending.count === 0 && pending === pendingDeletesRef.current) {
          keptFocusRef.current?.stopSoon()
        }
      })
    },
    [activeWorktreeId, containerRef, focusRow, requestDeleteAll, rowProjection]
  )
}

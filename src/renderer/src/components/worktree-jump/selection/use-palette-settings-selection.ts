import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { CREATE_WORKTREE_ITEM_ID } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'

const ENABLED_ITEM = '[cmdk-item]:not([aria-disabled="true"])'

function rowAtOffset(list: HTMLElement | null, offset: number | null): HTMLElement | undefined {
  const rows = Array.from(list?.querySelectorAll<HTMLElement>(ENABLED_ITEM) ?? [])
  const selected = rows.findIndex((row) => row.getAttribute('aria-selected') === 'true')
  if (offset === null) {
    return rows[selected]
  }
  // cmdk wraps in both directions. With no selection, Up starts at the end.
  const start = selected === -1 && offset < 0 ? 0 : selected
  return rows.at((start + offset) % rows.length)
}

export function usePaletteSettingsSelection({
  visible,
  query,
  deferredQuery,
  scope,
  taskSourceUrl,
  settingsStatus,
  selectionMovedByUserRef,
  inputRef,
  listRef,
  setSelectedItemId
}: WorktreeJumpPaletteController) {
  const pendingRef = useRef<{ offset: number | null; enter: boolean } | null>(null)
  const cancel = useCallback(() => {
    pendingRef.current = null
  }, [])

  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    window.addEventListener('blur', cancel)
    return () => {
      cancel()
      window.removeEventListener('blur', cancel)
    }
  }, [cancel, visible])

  useLayoutEffect(() => cancel, [cancel, query, scope])

  useLayoutEffect(() => {
    const pending = pendingRef.current
    if (settingsStatus === 'failed') {
      cancel()
      return
    }
    if (!pending || settingsStatus !== 'ready' || query !== deferredQuery) {
      return
    }
    // Let the controller and cmdk commit the full query's default before applying queued moves.
    queueMicrotask(() => {
      if (pendingRef.current !== pending) {
        return
      }
      cancel()
      const row = rowAtOffset(listRef.current, pending.offset)
      const id = row?.dataset.value
      if (!row || !id || (pending.offset === null && id === CREATE_WORKTREE_ITEM_ID)) {
        return
      }
      if (pending.offset !== null) {
        selectionMovedByUserRef.current = true
        setSelectedItemId(id)
        row.scrollIntoView({ block: 'nearest' })
      }
      if (pending.enter) {
        row.click()
      }
    })
  }, [
    cancel,
    deferredQuery,
    listRef,
    query,
    selectionMovedByUserRef,
    setSelectedItemId,
    settingsStatus
  ])

  function markExplicit(): void {
    cancel()
    selectionMovedByUserRef.current = true
  }

  function onPointerSelection(event: MouseEvent): void {
    if (event.target instanceof Element && event.target.closest(ENABLED_ITEM)) {
      markExplicit()
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (
      event.target !== inputRef.current ||
      event.defaultPrevented ||
      isImeCompositionKeyDown(event)
    ) {
      return
    }
    const key = event.key
    const down = key === 'ArrowDown' || (event.ctrlKey && (key === 'n' || key === 'j'))
    const up = key === 'ArrowUp' || (event.ctrlKey && (key === 'p' || key === 'k'))
    const waiting =
      settingsStatus === 'loading' &&
      query.trim() &&
      scope === 'all' &&
      !taskSourceUrl &&
      !selectionMovedByUserRef.current
    if (waiting && (key === 'Enter' || down || up)) {
      const target =
        key !== 'Enter' && deferredQuery === query
          ? rowAtOffset(listRef.current, down ? 1 : -1)
          : undefined
      if (!target || target.dataset.value === CREATE_WORKTREE_ITEM_ID) {
        event.preventDefault()
        event.stopPropagation()
        const pending = pendingRef.current ?? { offset: null, enter: false }
        pendingRef.current =
          key === 'Enter'
            ? { ...pending, enter: true }
            : { offset: (pending.offset ?? 0) + (down ? 1 : -1), enter: false }
        return
      }
    }
    if (down || up || key === 'Home' || key === 'End') {
      markExplicit()
    }
  }

  return { cancel, onPointerSelection, onKeyDown }
}

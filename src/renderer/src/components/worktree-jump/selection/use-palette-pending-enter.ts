import { useCallback, useLayoutEffect, useRef } from 'react'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { CREATE_WORKTREE_ITEM_ID } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'

export function usePalettePendingEnter({
  visible,
  query,
  deferredQuery,
  scope,
  taskSourceUrl,
  settingsStatus,
  resultsReady,
  inputRef,
  listRef
}: WorktreeJumpPaletteController) {
  const pendingEnter = useRef(false)
  const cancel = useCallback(() => {
    pendingEnter.current = false
  }, [])

  // A close and reopen can share the same mounted input and query.
  useLayoutEffect(() => cancel, [cancel, visible, query, scope])
  useLayoutEffect(() => {
    if (!visible || settingsStatus === 'failed') {
      cancel()
      return
    }
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [cancel, visible, settingsStatus])

  useLayoutEffect(() => {
    if (
      !pendingEnter.current ||
      !resultsReady ||
      settingsStatus !== 'ready' ||
      query !== deferredQuery
    ) {
      return
    }
    // Let cmdk commit the ranked default before activating it.
    queueMicrotask(() => {
      if (!pendingEnter.current) {
        return
      }
      cancel()
      const row = listRef.current?.querySelector<HTMLElement>(
        '[cmdk-item][aria-selected="true"]:not([aria-disabled="true"])'
      )
      if (row && (taskSourceUrl || row.dataset.value !== CREATE_WORKTREE_ITEM_ID)) {
        row.click()
      }
    })
  }, [cancel, deferredQuery, listRef, query, resultsReady, settingsStatus, taskSourceUrl])

  return {
    cancel,
    onKeyDown: (event: React.KeyboardEvent) => {
      if (
        event.key === 'Enter' &&
        event.target === inputRef.current &&
        !event.defaultPrevented &&
        !isImeCompositionKeyDown(event)
      ) {
        event.preventDefault()
        event.stopPropagation()
        pendingEnter.current = true
      }
    }
  }
}

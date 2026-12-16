import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { CREATE_WORKTREE_ITEM_ID } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'

const ENABLED_ITEM = '[cmdk-item]:not([aria-disabled="true"])'
const MOVE_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
const VIM_MOVE_KEYS = new Set(['n', 'j', 'p', 'k'])

export function isPaletteNavigationKey(event: React.KeyboardEvent): boolean {
  return MOVE_KEYS.has(event.key) || (event.ctrlKey && VIM_MOVE_KEYS.has(event.key))
}

/** cmdk scrolls before the controlled selection lands. A rerank can also move the same row. */
export function usePaletteKeyboardSelectionReveal(
  {
    dialogElement,
    listRef,
    inputRef,
    setSelectedItemId,
    query,
    deferredQuery,
    resultsReady,
    visible,
    commandSelectedItemId: selectedItemId,
    listEntryRenderKeys,
    explicitSelectionRef
  }: WorktreeJumpPaletteController,
  cancelPendingActivation: () => void
) {
  const keyboardMoveRef = useRef(false)
  const [reassertSelection, setReassertSelection] = useState(false)
  // cmdk reapplies the controlled value only when the prop changes after its own fallback.
  useLayoutEffect(() => {
    if (reassertSelection) {
      setReassertSelection(false)
    }
  }, [reassertSelection])
  const previousId = useRef('')
  const selectedIndex = listEntryRenderKeys.indexOf(selectedItemId)
  useLayoutEffect(() => {
    const list = listRef.current
    // cmdk updates the active descendant on its own moves, but not on controlled reranks.
    const selected =
      dialogElement && visible && resultsReady && selectedItemId
        ? list?.querySelector(`[cmdk-item][data-value="${CSS.escape(selectedItemId)}"]`)
        : null
    for (const element of [inputRef.current, list]) {
      if (!element || element.getAttribute('aria-activedescendant') === (selected?.id ?? null)) {
        continue
      }
      if (selected?.id) {
        element.setAttribute('aria-activedescendant', selected.id)
      } else {
        element.removeAttribute('aria-activedescendant')
      }
    }
  }, [dialogElement, inputRef, listRef, resultsReady, selectedItemId, selectedIndex, visible])
  useLayoutEffect(() => {
    const list = listRef.current
    const retained =
      previousId.current === selectedItemId &&
      explicitSelectionRef.current?.itemId === selectedItemId
    previousId.current = selectedItemId
    if ((!keyboardMoveRef.current && !retained) || !list || !selectedItemId) {
      return
    }
    keyboardMoveRef.current = false
    const selected = list.querySelector(`[cmdk-item][data-value="${CSS.escape(selectedItemId)}"]`)
    if (selected === list.querySelector(ENABLED_ITEM)) {
      list.scrollTop = 0
    } else {
      selected?.scrollIntoView({ block: 'nearest' })
    }
  }, [listRef, selectedItemId, selectedIndex, explicitSelectionRef])

  function selectExplicitly(itemId: string): void {
    explicitSelectionRef.current = itemId ? { query, itemId } : null
    setSelectedItemId(itemId)
  }

  return {
    value: reassertSelection ? undefined : resultsReady ? selectedItemId : '',
    onValueChange: (itemId: string) => {
      if (keyboardMoveRef.current && query === deferredQuery) {
        selectExplicitly(itemId)
      } else if (itemId === CREATE_WORKTREE_ITEM_ID || explicitSelectionRef.current) {
        if (itemId !== selectedItemId && itemId !== explicitSelectionRef.current?.itemId) {
          setReassertSelection(true)
        }
      } else if (query === deferredQuery) {
        setSelectedItemId(itemId)
      }
    },
    // Bubble phase skips keys claimed by the emoji picker or Filter menu.
    onKeyDown: (event: React.KeyboardEvent) => {
      keyboardMoveRef.current = query === deferredQuery && isPaletteNavigationKey(event)
      if (keyboardMoveRef.current) {
        // cmdk calls onValueChange synchronously unless navigation confirms the current row.
        selectExplicitly(selectedItemId)
        queueMicrotask(() => {
          keyboardMoveRef.current = false
        })
      }
    },
    onPointerSelection: (event: MouseEvent) => {
      keyboardMoveRef.current = false
      const id =
        event.target instanceof Element &&
        event.target.closest<HTMLElement>(ENABLED_ITEM)?.dataset.value
      if (id) {
        cancelPendingActivation()
        if (query !== deferredQuery) {
          event.stopPropagation()
          return
        }
        selectExplicitly(id)
      }
    }
  }
}

import { useLayoutEffect, useRef, type MouseEvent } from 'react'
import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'

const ENABLED_ITEM = '[cmdk-item]:not([aria-disabled="true"])'
const MOVE_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
const VIM_MOVE_KEYS = new Set(['n', 'j', 'p', 'k'])

export function isPaletteNavigationKey(event: React.KeyboardEvent): boolean {
  return (
    (MOVE_KEYS.has(event.key) && !isCommandInputCaretKey(event)) ||
    (event.ctrlKey && VIM_MOVE_KEYS.has(event.key))
  )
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
    onValueChange: (itemId: string) => {
      if (query !== deferredQuery) {
        return
      }
      if (keyboardMoveRef.current) {
        selectExplicitly(itemId)
      } else {
        setSelectedItemId(itemId)
      }
    },
    // Bubble phase skips keys claimed by the emoji picker or Filter menu.
    onKeyDown: (event: React.KeyboardEvent) => {
      keyboardMoveRef.current =
        query === deferredQuery &&
        event.target === inputRef.current &&
        !event.defaultPrevented &&
        !isImeCompositionKeyDown(event) &&
        isPaletteNavigationKey(event)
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

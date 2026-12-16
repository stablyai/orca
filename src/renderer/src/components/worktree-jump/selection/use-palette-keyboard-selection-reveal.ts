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
    resultsReady,
    visible,
    commandSelectedItemId: selectedItemId,
    listEntryRenderKeys,
    selectionMovedByUserRef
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
    const retained = previousId.current === selectedItemId && selectionMovedByUserRef.current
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
  }, [listRef, selectedItemId, selectedIndex, selectionMovedByUserRef])

  return {
    // Bubble phase skips keys claimed by the emoji picker or Filter menu.
    onKeyDown: (event: React.KeyboardEvent) => {
      keyboardMoveRef.current =
        event.target === inputRef.current &&
        !event.defaultPrevented &&
        !isImeCompositionKeyDown(event) &&
        isPaletteNavigationKey(event)
      if (keyboardMoveRef.current) {
        // cmdk skips onValueChange when navigation lands on the implicit highlight.
        setSelectedItemId(selectedItemId)
        selectionMovedByUserRef.current = true
      }
    },
    onPointerSelection: (event: MouseEvent) => {
      keyboardMoveRef.current = false
      const id =
        event.target instanceof Element &&
        event.target.closest<HTMLElement>(ENABLED_ITEM)?.dataset.value
      if (id) {
        cancelPendingActivation()
        selectionMovedByUserRef.current = true
        // cmdk skips onValueChange when the pointer confirms an implicit highlight.
        setSelectedItemId(id)
      }
    }
  }
}

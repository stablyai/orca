import { flushSync } from 'react-dom'
import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'

const ENABLED_ITEM = '[cmdk-item]:not([aria-disabled="true"])'
const MOVE_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
const VIM_MOVE_KEYS = new Set(['n', 'j', 'p', 'k'])

export function isPaletteNavigationKey(event: React.KeyboardEvent): boolean {
  return MOVE_KEYS.has(event.key) || (event.ctrlKey && VIM_MOVE_KEYS.has(event.key))
}

function revealSelection(list: HTMLElement | null, itemId: string): void {
  if (!list || !itemId) {
    return
  }
  const selected = list.querySelector(`[cmdk-item][data-value="${CSS.escape(itemId)}"]`)
  if (selected && selected === list.querySelector(ENABLED_ITEM)) {
    list.scrollTop = 0
  } else {
    selected?.scrollIntoView({ block: 'nearest' })
  }
}

/** cmdk scrolls before the controlled selection lands. A rerank can also move the same row. */
export function usePaletteKeyboardSelectionReveal(
  {
    dialogElement,
    listRef,
    inputRef,
    selectExplicitly,
    openSession,
    query,
    deferredQuery,
    includesSettings,
    revealSearchNow,
    resultsReady,
    visible,
    commandSelectedItemId: selectedItemId,
    listEntryRenderKeys,
    explicitSelectionRef
  }: WorktreeJumpPaletteController,
  cancelPendingActivation: () => void
) {
  const keyboardMoveRef = useRef(false)
  const keyboardRevealRef = useRef<string | null>(null)
  const [reassertSelection, setReassertSelection] = useState(false)

  function cancelKeyboardMove(): void {
    keyboardMoveRef.current = false
    keyboardRevealRef.current = null
  }
  useLayoutEffect(() => {
    // A batched reopen can keep cmdk's uncommitted move even when the controlled value is unchanged.
    if (openSession && keyboardRevealRef.current) {
      setReassertSelection(true)
    }
    cancelKeyboardMove()
    if (!openSession) {
      return
    }
    window.addEventListener('blur', cancelKeyboardMove)
    return () => window.removeEventListener('blur', cancelKeyboardMove)
  }, [openSession])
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
  }, [
    dialogElement,
    inputRef,
    listRef,
    openSession,
    resultsReady,
    selectedItemId,
    selectedIndex,
    visible
  ])
  useLayoutEffect(() => {
    const keyboardTarget = keyboardRevealRef.current
    keyboardRevealRef.current = null
    const retained =
      previousId.current === selectedItemId &&
      explicitSelectionRef.current?.itemId === selectedItemId
    previousId.current = selectedItemId
    if (visible && (retained || keyboardTarget === selectedItemId)) {
      revealSelection(listRef.current, selectedItemId)
    }
  }, [listRef, selectedItemId, selectedIndex, explicitSelectionRef, visible])

  return {
    value: reassertSelection ? undefined : resultsReady ? selectedItemId : '',
    onValueChange: (itemId: string) => {
      if (keyboardMoveRef.current && query === deferredQuery) {
        keyboardMoveRef.current = false
        keyboardRevealRef.current = itemId
        selectExplicitly(itemId)
      } else if (itemId !== selectedItemId && itemId !== explicitSelectionRef.current?.itemId) {
        // cmdk resets to the first DOM row on search changes, even if recents rank above it.
        setReassertSelection(true)
      }
    },
    // cmdk must see the current ranking when this navigation key bubbles.
    onKeyDownCapture: (event: React.KeyboardEvent) => {
      if (!includesSettings && query !== deferredQuery && isPaletteNavigationKey(event)) {
        flushSync(revealSearchNow)
      }
    },
    // Bubble phase skips keys claimed by the emoji picker or Filter menu.
    onKeyDown: (event: React.KeyboardEvent) => {
      keyboardMoveRef.current = query === deferredQuery && isPaletteNavigationKey(event)
      if (keyboardMoveRef.current) {
        // cmdk calls onValueChange synchronously unless navigation confirms the current row.
        selectExplicitly(selectedItemId)
        queueMicrotask(() => {
          if (keyboardMoveRef.current) {
            keyboardMoveRef.current = false
            revealSelection(listRef.current, selectedItemId)
          }
        })
      }
    },
    onBlur: (event: React.FocusEvent) => {
      // cmdk moves focus from the root to the input before calling onValueChange.
      if (event.target !== event.currentTarget || event.relatedTarget !== inputRef.current) {
        cancelKeyboardMove()
      }
      cancelPendingActivation()
    },
    onPointerSelection: (event: MouseEvent) => {
      cancelKeyboardMove()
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

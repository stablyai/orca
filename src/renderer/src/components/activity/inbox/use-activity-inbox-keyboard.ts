// Keys on a focused inbox row: J/K or arrows move, Enter opens (the row is a button), U toggles read, E or
// Backspace clears, X picks, Esc drops the picks, Shift+Esc marks all read. Only for focus inside the list
// itself: a bot item's quick-reply popover is portaled but still bubbles React events through the row.
import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { layoutLetterFromKeyEvent } from '../../../../../shared/keybindings/layout-letter'

const ROW_ATTRIBUTE = 'data-activity-inbox-key'

// Compared raw, not through a selector: CSS.escape turns the NUL in a bot item's key into U+FFFD.
function rowButton(list: HTMLElement, key: string): HTMLButtonElement | null {
  for (const row of list.querySelectorAll(`[${ROW_ATTRIBUTE}]`)) {
    if (row.getAttribute(ROW_ATTRIBUTE) === key) {
      return row.querySelector<HTMLButtonElement>('[data-activity-inbox-row-button]')
    }
  }
  return null
}

export function useActivityInboxKeyboard({
  listRef,
  fallbackFocusRef,
  orderedKeys,
  openEntry,
  onToggleRead,
  onClear,
  onPick,
  onDropPicks,
  onMarkAllRead
}: {
  listRef: React.RefObject<HTMLElement | null>
  /** Takes focus when a key clears the last row, so focus stays in Activity. */
  fallbackFocusRef: React.RefObject<HTMLElement | null>
  orderedKeys: readonly string[]
  openEntry: (entry: ActivityInboxEntry) => boolean
  /** Toggles read; returns whether the row left the list, so focus moves on. */
  onToggleRead: (key: string) => boolean
  /** Clears the row; returns whether it left the list, so focus moves on. */
  onClear: (key: string) => boolean
  onPick: (key: string, range: boolean) => void
  /** Returns whether there were picks to drop, so Esc stays free otherwise. */
  onDropPicks: () => boolean
  onMarkAllRead: () => void
}): {
  focusedKey: string | null
  restoreAfterDismiss: (key: string) => void
  onOpened: (entry: ActivityInboxEntry) => void
  onClickCapture: (event: React.MouseEvent<HTMLElement>) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
  onFocus: (event: React.FocusEvent<HTMLElement>) => void
} {
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  // A row moved to by key may be outside the virtual window; it mounts in the same commit, since the
  // list always renders its active row, and takes focus right after.
  const pendingFocusRef = useRef<string | null>(null)
  useEffect(() => {
    const list = listRef.current
    const pending = pendingFocusRef.current
    if (!list || pending === null || pending !== focusedKey) {
      return
    }
    pendingFocusRef.current = null
    rowButton(list, pending)?.focus({ preventScroll: false })
  }, [listRef, focusedKey])

  const moveTo = useCallback((key: string | undefined) => {
    if (key !== undefined) {
      pendingFocusRef.current = key
      setFocusedKey(key)
    }
  }, [])

  const restoreAt = useLatestHandler((key: string, index: number) => {
    if (document.activeElement !== document.body || orderedKeys.includes(key)) {
      return
    }
    const next = orderedKeys[index] ?? orderedKeys.at(-1)
    if (next === undefined) {
      fallbackFocusRef.current?.focus({ preventScroll: true })
    } else {
      moveTo(next)
    }
  })
  const restoreAfterDismiss = (key: string): void => {
    // Capture the position before filtering removes the anchor.
    const index = orderedKeys.indexOf(key)
    if (index !== -1) {
      requestAnimationFrame(() => restoreAt(key, index))
    }
  }

  const onFocus = useCallback((event: React.FocusEvent<HTMLElement>) => {
    const target = event.target
    const key =
      target instanceof Element
        ? target.closest(`[${ROW_ATTRIBUTE}]`)?.getAttribute(ROW_ATTRIBUTE)
        : null
    if (!key) {
      return
    }
    // A new active row scrolls into view, which on mouse-down would move a clipped row out from under the click.
    const keyboardFocus = target instanceof Element && target.matches(':focus-visible')
    setFocusedKey((current) => (keyboardFocus || current === key ? key : null))
  }, [])

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      const target = event.target
      if (
        !(target instanceof Element) ||
        !listRef.current?.contains(target) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        target.closest('input, textarea, [contenteditable="true"]')
      ) {
        return
      }
      const key = target.closest(`[${ROW_ATTRIBUTE}]`)?.getAttribute(ROW_ATTRIBUTE) ?? null
      if (event.key === 'Escape') {
        if (event.shiftKey) {
          event.preventDefault()
          onMarkAllRead()
          // Under Unreads the focused row leaves with the rest: keep focus in Activity.
          requestAnimationFrame(() => {
            if (document.activeElement === document.body) {
              fallbackFocusRef.current?.focus({ preventScroll: true })
            }
          })
        } else if (onDropPicks()) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (key === null) {
        return
      }
      const index = orderedKeys.indexOf(key)
      const moveOn = (): void => {
        const next = orderedKeys[index + 1] ?? orderedKeys[index - 1]
        if (next === undefined) {
          fallbackFocusRef.current?.focus({ preventScroll: true })
        } else {
          moveTo(next)
        }
      }
      switch (layoutLetterFromKeyEvent(event) || event.key.toLowerCase()) {
        case 'j':
        case 'arrowdown':
          event.preventDefault()
          moveTo(orderedKeys[index + 1])
          return
        case 'k':
        case 'arrowup':
          event.preventDefault()
          moveTo(orderedKeys[index - 1])
          return
        case 'u':
          event.preventDefault()
          if (onToggleRead(key)) {
            moveOn()
          }
          return
        case 'x':
          event.preventDefault()
          onPick(key, event.shiftKey)
          return
        case 'e':
        case 'backspace':
          event.preventDefault()
          if (onClear(key)) {
            moveOn()
          }
      }
    },
    [
      listRef,
      fallbackFocusRef,
      orderedKeys,
      moveTo,
      onToggleRead,
      onClear,
      onPick,
      onDropPicks,
      onMarkAllRead
    ]
  )

  const suppressRepeat = useRef(false)
  const onOpened = useCallback(
    (entry: ActivityInboxEntry) => {
      if (openEntry(entry)) {
        pendingFocusRef.current = null
        setFocusedKey(null)
        suppressRepeat.current = true
      }
    },
    [openEntry]
  )

  // A repeated press can focus the next row before its click as the read result disappears.
  const onClickCapture = (event: React.MouseEvent<HTMLElement>): void => {
    if (event.button !== 0) {
      return
    }
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
      return
    }
    if (event.detail <= 1) {
      suppressRepeat.current = false
    } else if (suppressRepeat.current) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  return { focusedKey, restoreAfterDismiss, onKeyDown, onFocus, onOpened, onClickCapture }
}

// Keys on a focused inbox row: J/K or arrows move, Enter opens (the row is a button), U toggles read, E or
// Backspace clears, X picks, Esc drops the picks, Shift+Esc marks all read. Only for focus inside the list
// itself: a bot item's quick-reply popover is portaled but still bubbles React events through the row.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { layoutLetterFromKeyEvent } from '#shared/keybindings/layout-letter'
import { isDomElement, isDomNode } from '@/lib/dom/blank-window'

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

/** The opened row can leave the list with your focus: hands it to a neighbor. */
function useOpenedRowFocusHandoff({
  listRef,
  fallbackFocusRef,
  orderedKeys,
  openedKey
}: {
  listRef: React.RefObject<HTMLElement | null>
  fallbackFocusRef: React.RefObject<HTMLElement | null>
  orderedKeys: readonly string[]
  openedKey: string | null
}): {
  /** Names the row holding your focus, or taking it back from the reply you just closed. */
  holdFocusedRow: (key: string) => void
  onBlur: (event: React.FocusEvent<HTMLElement>) => void
} {
  const focusedRowKeyRef = useRef<string | null>(null)
  const lastOrderedKeysRef = useRef(orderedKeys)
  useLayoutEffect(() => {
    const lastOrderedKeys = lastOrderedKeysRef.current
    lastOrderedKeysRef.current = orderedKeys
    // The list can render into the Activity window, whose document is not this one.
    const doc =
      listRef.current?.ownerDocument ?? fallbackFocusRef.current?.ownerDocument ?? document
    if (
      openedKey === null ||
      focusedRowKeyRef.current !== openedKey ||
      doc.activeElement !== doc.body ||
      orderedKeys.includes(openedKey)
    ) {
      return
    }
    const index = lastOrderedKeys.indexOf(openedKey)
    if (index === -1) {
      return
    }
    const next = lastOrderedKeys[index + 1] ?? lastOrderedKeys[index - 1]
    const button = next !== undefined && listRef.current && rowButton(listRef.current, next)
    ;(button || fallbackFocusRef.current)?.focus({ preventScroll: true })
  }, [listRef, fallbackFocusRef, orderedKeys, openedKey])

  const holdFocusedRow = useCallback((key: string) => {
    focusedRowKeyRef.current = key
  }, [])
  // React sends no blur for a focused row it removes, so a blur means you moved on, or the whole window lost focus.
  const onBlur = useCallback((event: React.FocusEvent<HTMLElement>) => {
    if (event.target.ownerDocument.activeElement !== event.target) {
      focusedRowKeyRef.current = null
    }
  }, [])
  return { holdFocusedRow, onBlur }
}

export function useActivityInboxKeyboard({
  listRef,
  fallbackFocusRef,
  orderedKeys,
  openedKey,
  unreadsOnly,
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
  openedKey: string | null
  unreadsOnly: boolean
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
  onBlur: (event: React.FocusEvent<HTMLElement>) => void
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

  const lastOpenedKeyRef = useRef<string | null>(null)
  // The row opened before this one can leave from above: correct before paint, so no later scroll is overridden.
  useLayoutEffect(() => {
    const lastOpenedKey = lastOpenedKeyRef.current
    lastOpenedKeyRef.current = openedKey
    if (!unreadsOnly || !openedKey || !lastOpenedKey || lastOpenedKey === openedKey) {
      return
    }
    const scroller = fallbackFocusRef.current
    const row =
      listRef.current && rowButton(listRef.current, openedKey)?.closest(`[${ROW_ATTRIBUTE}]`)
    if (scroller && row) {
      const hidden = scroller.getBoundingClientRect().top - row.getBoundingClientRect().top
      if (hidden > 0) {
        scroller.scrollTop -= hidden
      }
    }
  }, [listRef, fallbackFocusRef, openedKey, unreadsOnly])

  const { holdFocusedRow, onBlur } = useOpenedRowFocusHandoff({
    listRef,
    fallbackFocusRef,
    orderedKeys,
    openedKey
  })

  const moveTo = useCallback((key: string | undefined) => {
    if (key !== undefined) {
      pendingFocusRef.current = key
      setFocusedKey(key)
    }
  }, [])

  // Closing a reply can remount its row, or unmount one scrolled out of the virtual window.
  const restoreAfterDismiss = (key: string): void => {
    holdFocusedRow(key)
    if (!unreadsOnly) {
      return
    }
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) {
        return
      }
      const button = listRef.current && rowButton(listRef.current, key)
      if (button) {
        button.focus()
      } else {
        moveTo(key)
      }
    })
  }

  const onFocus = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      const target = event.target
      const key = isDomElement(target)
        ? target.closest(`[${ROW_ATTRIBUTE}]`)?.getAttribute(ROW_ATTRIBUTE)
        : null
      if (!key) {
        return
      }
      holdFocusedRow(key)
      // A new active row scrolls into view, which on mouse-down would move a clipped row out from under the click.
      const keyboardFocus = isDomElement(target) && target.matches(':focus-visible')
      setFocusedKey((current) => (keyboardFocus || current === key ? key : null))
    },
    [holdFocusedRow]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      const target = event.target
      if (
        !isDomElement(target) ||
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
          // Under Unreads the focused row can leave with the rest: keep focus in Activity.
          requestAnimationFrame(() => {
            // The list may be gone but the scroll container stays; gone with its window, nothing to focus.
            const doc = fallbackFocusRef.current?.ownerDocument
            if (doc && doc.activeElement === doc.body) {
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

  // Opening a row can drop the one opened before it, so a repeated press can land on a different row.
  const onClickCapture = (event: React.MouseEvent<HTMLElement>): void => {
    if (event.button !== 0) {
      return
    }
    if (!isDomNode(event.target) || !event.currentTarget.contains(event.target)) {
      return
    }
    if (event.detail <= 1) {
      suppressRepeat.current = false
    } else if (suppressRepeat.current) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  return { focusedKey, restoreAfterDismiss, onKeyDown, onFocus, onBlur, onOpened, onClickCapture }
}

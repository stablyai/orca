// A view shown enlarged or floating stays in its transcript row, where its frame was loaded: moving
// a frame reloads it. So that row stays drawn while the reader scrolls away from it.

import { useMemo, useSyncExternalStore, type RefObject } from 'react'

type HeldRow = { scroller: Element; rowKey: string }

const SCROLLER_SELECTOR = '[data-native-chat-scroll]'
const ROW_KEY_ATTRIBUTE = 'data-native-chat-row-key'
const NO_ROWS: readonly string[] = []

// By mounted card, not by view: two panes of one chat hold their own rows.
const held = new Map<object, HeldRow>()
const listeners = new Set<() => void>()
// The list a scroller last answered with, so an unchanged answer keeps its identity.
const answered = new WeakMap<Element, readonly string[]>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function heldRowKeys(scroller: Element | null): readonly string[] {
  if (!scroller || held.size === 0) {
    return NO_ROWS
  }
  const keys = [...held.values()]
    .filter((row) => row.scroller === scroller)
    .map((row) => row.rowKey)
  const previous = answered.get(scroller) ?? NO_ROWS
  if (previous.length === keys.length && previous.every((key, index) => key === keys[index])) {
    return previous
  }
  const next = keys.length === 0 ? NO_ROWS : keys
  answered.set(scroller, next)
  return next
}

/** Keeps the transcript row `element` sits in drawn; the returned function lets it go. */
export function holdNativeChatMcpAppViewRow(element: Element): () => void {
  const scroller = element.closest(SCROLLER_SELECTOR)
  const rowKey = element.closest(`[${ROW_KEY_ATTRIBUTE}]`)?.getAttribute(ROW_KEY_ATTRIBUTE)
  if (!scroller || !rowKey) {
    return () => {}
  }
  const registration = {}
  held.set(registration, { scroller, rowKey })
  notify()
  return () => {
    if (held.delete(registration)) {
      notify()
    }
  }
}

/** The transcript's pinned rows, with the rows that hold a lifted view. */
export function useNativeChatRowsHoldingLiftedViews(
  pinned: ReadonlySet<number>,
  scrollRef: RefObject<Element | null>,
  rowKeys: readonly string[]
): ReadonlySet<number> {
  const heldKeys = useSyncExternalStore(subscribe, () => heldRowKeys(scrollRef.current))
  return useMemo(() => {
    if (heldKeys.length === 0) {
      return pinned
    }
    const indexes = new Set(pinned)
    for (const key of heldKeys) {
      const index = rowKeys.indexOf(key)
      if (index !== -1) {
        indexes.add(index)
      }
    }
    return indexes
  }, [heldKeys, pinned, rowKeys])
}

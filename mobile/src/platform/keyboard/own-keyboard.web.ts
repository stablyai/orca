import { useCallback, useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { currentSoftKeyboardHeight, subscribeSoftKeyboard } from './keyboard-occlusion.web'
import { isTextField } from './keyboard-persisting-taps'

const SHEET = '[aria-modal="true"]'

/** The field the open keyboard types into, kept while a closing keyboard has already lost it. */
let typing: Element | null = null
/** The last such field outside a sheet. */
let typingBehindSheet: Element | null = null
/** Docks that lift themselves inside a larger column, which then stays where it is. */
const inner = new Set<RefObject<HostInstance | null>>()

const holds = (dock: RefObject<HostInstance | null>, field: Element | null): boolean => {
  const node: unknown = dock.current
  return node instanceof HTMLElement && node.contains(field)
}

function ownHeight(column: RefObject<HostInstance | null> | undefined): number {
  const height = currentSoftKeyboardHeight()
  if (height === 0) {
    typing = null
    typingBehindSheet = null
    return 0
  }
  const active = document.activeElement
  if (active !== null && (isTextField(active) || active instanceof HTMLIFrameElement)) {
    typing = active
    if (active.closest(SHEET) === null) {
      typingBehindSheet = active
    }
  }
  const node: unknown = column?.current
  if (column !== undefined && !(node instanceof HTMLElement)) {
    return 0
  }
  if (typing === null || !(node instanceof HTMLElement)) {
    return height
  }
  const sheet = typing.closest(SHEET)
  // A sheet's keyboard leaves what is behind the sheet where it was.
  const field = sheet === null || sheet.contains(node) ? typing : typingBehindSheet
  if (!node.contains(field)) {
    return 0
  }
  for (const dock of inner) {
    if (dock !== column && holds(dock, field)) {
      return 0
    }
  }
  return height
}

function subscribe(onChange: () => void): () => void {
  const stop = subscribeSoftKeyboard(onChange, onChange)
  document.addEventListener('focusin', onChange)
  return () => {
    stop()
    document.removeEventListener('focusin', onChange)
  }
}

/**
 * The keyboard's height while it types into a field inside `column` (the page without one), and 0
 * while it types elsewhere. With `ridesInside`, a column around this one leaves that field to it.
 */
export function useOwnKeyboardOcclusion(
  column?: RefObject<HostInstance | null>,
  ridesInside = false
): number {
  useLayoutEffect(() => {
    if (!column || !ridesInside) {
      return undefined
    }
    inner.add(column)
    return () => {
      inner.delete(column)
    }
  }, [column, ridesInside])
  return useSyncExternalStore(
    subscribe,
    useCallback(() => ownHeight(column), [column])
  )
}

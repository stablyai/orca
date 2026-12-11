import type React from 'react'

// Why: Chromium turns :focus-visible on for a pointer-focused element on the next key press,
// so the list container ring must track how focus arrived rather than :focus-visible alone.
const LIST_POINTER_FOCUS_ATTRIBUTE = 'data-pointer-focus'

function matchesFocusVisible(element: HTMLElement): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return true
  }
}

export function markSidebarListPointerFocus(list: HTMLElement | null): void {
  list?.setAttribute(LIST_POINTER_FOCUS_ATTRIBUTE, '')
}

export function clearSidebarListPointerFocus(list: HTMLElement | null): void {
  list?.removeAttribute(LIST_POINTER_FOCUS_ATTRIBUTE)
}

export function handleSidebarListPointerDownCapture(
  event: React.PointerEvent<HTMLDivElement>
): void {
  // Re-clicking inside an already-focused list won't fire focus again; drop any keyboard ring.
  if (event.currentTarget.ownerDocument.activeElement === event.currentTarget) {
    markSidebarListPointerFocus(event.currentTarget)
  }
}

export function handleSidebarListFocus(event: React.FocusEvent<HTMLDivElement>): void {
  if (event.target !== event.currentTarget) {
    return
  }
  // Preserve pointer-focus across window blur/refocus; in-app blur already cleared the attribute.
  if (event.currentTarget.hasAttribute(LIST_POINTER_FOCUS_ATTRIBUTE)) {
    return
  }
  if (!matchesFocusVisible(event.currentTarget)) {
    markSidebarListPointerFocus(event.currentTarget)
  }
}

export function handleSidebarListBlur(event: React.FocusEvent<HTMLDivElement>): void {
  if (event.target !== event.currentTarget) {
    return
  }
  // Keep pointer-focus on window blur so returning to the app does not reveal a focus ring.
  if (event.relatedTarget !== null || event.currentTarget.ownerDocument.hasFocus()) {
    clearSidebarListPointerFocus(event.currentTarget)
  }
}

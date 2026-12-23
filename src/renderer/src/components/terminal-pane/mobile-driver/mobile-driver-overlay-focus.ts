import { INPUT_PROXY_SELECTOR } from '@/lib/text-input/focus/editable-target'

type FocusLike = {
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
  contains?: (node: unknown) => boolean
}

function isFocusLike(value: unknown): value is FocusLike {
  return typeof value === 'object' && value !== null
}

export function isInsideHiddenTree(element: HTMLElement): boolean {
  return element.closest('[aria-hidden="true"], [hidden], [inert]') !== null
}

export function shouldFocusMobileDriverAction(
  active: unknown,
  body?: unknown,
  focusScope?: unknown
): boolean {
  if (!isFocusLike(active) || active === body) {
    return true
  }

  // Move focus from this pane's paused input (xterm, page proxy, webview) to recovery; other panes keep theirs.
  if (active.closest?.(`${INPUT_PROXY_SELECTOR}, webview`)) {
    return isFocusLike(focusScope) && focusScope.contains?.(active) === true
  }

  if (active.isContentEditable === true) {
    return false
  }

  return !active.closest?.(
    'input, textarea, select, [contenteditable=""], [contenteditable="true"]'
  )
}

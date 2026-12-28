import * as React from 'react'

const SUPPRESS_ATTR = 'data-suppress-initial-focus-ring'
const FOCUS_RING_REVEAL_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
const KEYBOARD_OPEN_KEYS = new Set([...FOCUS_RING_REVEAL_KEYS, 'Enter', ' '])

let lastInputWasKeyboard = false
let modalityTrackingInstalled = false

function isTextEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable
}

function ensureModalityTracking(): void {
  if (modalityTrackingInstalled || typeof document === 'undefined') {
    return
  }
  modalityTrackingInstalled = true
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (
        event.key === 'Tab' ||
        (KEYBOARD_OPEN_KEYS.has(event.key) && !isTextEditableTarget(event.target))
      ) {
        lastInputWasKeyboard = true
      }
    },
    true
  )
  document.addEventListener(
    'pointerdown',
    () => {
      lastInputWasKeyboard = false
    },
    true
  )
}

ensureModalityTracking()

/** Keep real DOM focus on a pointer-opened overlay's auto-focused button while hiding its ring until keyboard navigation or focus change. */
export function useSuppressInitialFocusRing<T extends HTMLElement>({
  onKeyDownCapture,
  onBlurCapture
}: {
  onKeyDownCapture?: React.KeyboardEventHandler<T>
  onBlurCapture?: React.FocusEventHandler<T>
} = {}) {
  ensureModalityTracking()
  const [contentNode, setContentNode] = React.useState<T | null>(null)
  const [openGeneration, setOpenGeneration] = React.useState(0)
  const readyRef = React.useRef(false)

  const syncOnOpen = React.useCallback((node: T) => {
    readyRef.current = false
    if (lastInputWasKeyboard) {
      node.removeAttribute(SUPPRESS_ATTR)
      return
    }
    node.setAttribute(SUPPRESS_ATTR, '')
    setOpenGeneration((n) => n + 1)
  }, [])

  React.useLayoutEffect(() => {
    readyRef.current = false
    if (!contentNode) {
      return undefined
    }
    if (contentNode.dataset.state !== 'closed') {
      syncOnOpen(contentNode)
    }
    let lastState = contentNode.dataset.state
    const observer = new MutationObserver(() => {
      const nextState = contentNode.dataset.state
      if (nextState === lastState) {
        return
      }
      lastState = nextState
      if (nextState === 'open') {
        syncOnOpen(contentNode)
      } else if (nextState === 'closed') {
        readyRef.current = false
        contentNode.removeAttribute(SUPPRESS_ATTR)
      }
    })
    observer.observe(contentNode, { attributes: true, attributeFilter: ['data-state'] })
    return () => {
      observer.disconnect()
      readyRef.current = false
    }
  }, [contentNode, syncOnOpen])

  // Arm blur-clearing only after mount/open effects (Radix onOpenAutoFocus, focus handoffs) settle.
  React.useEffect(() => {
    if (openGeneration > 0 && contentNode && contentNode.dataset.state !== 'closed') {
      readyRef.current = true
    }
  }, [contentNode, openGeneration])

  return {
    ref: setContentNode,
    onKeyDownCapture: (event: React.KeyboardEvent<T>) => {
      if (contentNode?.hasAttribute(SUPPRESS_ATTR) && FOCUS_RING_REVEAL_KEYS.has(event.key)) {
        contentNode.removeAttribute(SUPPRESS_ATTR)
      }
      onKeyDownCapture?.(event)
    },
    onBlurCapture: (event: React.FocusEvent<T>) => {
      if (
        readyRef.current &&
        contentNode?.hasAttribute(SUPPRESS_ATTR) &&
        event.target !== event.currentTarget &&
        event.relatedTarget !== null
      ) {
        contentNode.removeAttribute(SUPPRESS_ATTR)
      }
      onBlurCapture?.(event)
    }
  }
}

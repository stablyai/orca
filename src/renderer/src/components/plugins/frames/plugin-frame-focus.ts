/** Belt to `inert`: while `refusing()`, focus landing in `element` is handed straight back. */
export function refuseFocusWhile(element: HTMLElement, refusing: () => boolean): () => void {
  const onFocus = (event: FocusEvent): void => {
    if (refusing() && event.target instanceof HTMLElement) {
      event.target.blur()
    }
  }
  element.addEventListener('focusin', onFocus)
  return () => element.removeEventListener('focusin', onFocus)
}

/**
 * Hands focus back to Orca before a frame under `container` is hidden, as a browser guest does
 * before it is detached: a focused guest that disappears can let macOS bring another app forward.
 */
export function moveFocusOutOfPluginFrames(container: HTMLElement): void {
  const active = document.activeElement
  if (active instanceof HTMLElement && container.contains(active)) {
    active.blur()
    window.focus()
  }
}

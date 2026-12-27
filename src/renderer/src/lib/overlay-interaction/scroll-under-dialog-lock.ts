function hasScroller(target: Node, overlay: HTMLElement): boolean {
  for (
    let node: Node | null = target;
    node && node !== overlay.parentNode;
    node = node.parentNode
  ) {
    if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight) {
      const { overflowY } = getComputedStyle(node)
      if (overflowY === 'auto' || overflowY === 'scroll') {
        return true
      }
    }
  }
  return false
}

/** Lets an overlay opened from a dialog scroll by wheel and touch: the dialog's scroll lock cancels both on document. */
export function keepScrollUnderDialogLock(overlay: HTMLElement): () => void {
  // Why body: React's own listeners for the overlay sit at or below it, so they still run.
  const { body } = overlay.ownerDocument
  const keep = (event: Event): void => {
    if (
      body.hasAttribute('data-scroll-locked') &&
      event.target instanceof Node &&
      overlay.contains(event.target) &&
      hasScroller(event.target, overlay)
    ) {
      event.stopPropagation()
    }
  }
  body.addEventListener('wheel', keep, { passive: true })
  body.addEventListener('touchmove', keep, { passive: true })
  return () => {
    body.removeEventListener('wheel', keep)
    body.removeEventListener('touchmove', keep)
  }
}

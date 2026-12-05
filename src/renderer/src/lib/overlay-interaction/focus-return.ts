type FocusTarget = HTMLElement | null

export function focusFirstAvailable(targets: readonly FocusTarget[]): boolean {
  for (const target of targets) {
    if (
      !target?.isConnected ||
      target.matches(':disabled, [aria-disabled="true"]') ||
      target.closest('[inert], [hidden]')
    ) {
      continue
    }
    target.focus({ preventScroll: true })
    if (target.ownerDocument.activeElement === target) {
      // A fallback can sit below the fold; reveal it without jumping a visible one.
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      return true
    }
  }
  return false
}

/** The elements in the order they appear on the page. */
export function inDocumentOrder(elements: Iterable<HTMLElement>): HTMLElement[] {
  return [...elements].sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  )
}

export function recoverFocusOnRemoval(
  row: HTMLElement,
  fallbacks: () => readonly FocusTarget[]
): () => void {
  return () => {
    const doc = row.ownerDocument
    if (!row.contains(doc.activeElement)) {
      return
    }
    // Wait for the commit to remove the row and attach any replacement targets.
    queueMicrotask(() => {
      if (!row.isConnected && doc.activeElement === doc.body) {
        focusFirstAvailable(fallbacks())
      }
    })
  }
}

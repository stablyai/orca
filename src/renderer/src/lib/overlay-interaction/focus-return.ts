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
      return true
    }
  }
  return false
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

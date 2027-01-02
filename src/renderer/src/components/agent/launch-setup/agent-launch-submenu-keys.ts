/**
 * Whether ← in the agent submenu belongs to the focused control rather than closing the submenu:
 * a text field with text in it, or a slider (effort), which steps down on ←.
 */
export function submenuArrowLeftOwnedByTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) {
    return !(target.matches('[cmdk-input]') && !target.value)
  }
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('[role="slider"]') !== null))
  )
}

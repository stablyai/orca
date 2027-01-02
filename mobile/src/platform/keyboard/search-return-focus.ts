// Remember the actual editor, not a selector that might match a different chat on return.
// The composer's focus() restores its ProseMirror selection, including a non-empty range.
export function captureSearchFocus(allowComposerFallback = false) {
  if (typeof document === 'undefined') {
    return null
  }
  const active = document.activeElement
  const field =
    active instanceof HTMLElement && active.matches('[contenteditable="true"],input,textarea')
      ? active
      : allowComposerFallback
        ? Array.from(
            document.querySelectorAll<HTMLElement>('[data-chat-composer] [contenteditable="true"]')
          ).find(canFocus)
        : undefined
  if (!field) {
    return null
  }
  return () => {
    requestAnimationFrame(() => {
      if (!canFocus(field) || document.querySelector('[aria-modal="true"], [role="menu"]')) {
        return
      }
      const current = document.activeElement
      if (
        current &&
        current !== document.body &&
        current !== field &&
        current.matches('input,textarea,[contenteditable="true"]')
      ) {
        return
      }
      field.focus({ preventScroll: true })
    })
  }
}

function canFocus(field: HTMLElement) {
  return (
    field.isConnected &&
    !field.closest('[inert],[aria-hidden="true"]') &&
    !field.matches(':disabled,[contenteditable="false"]') &&
    field.getClientRects().length > 0
  )
}

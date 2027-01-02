// A queued edit can precede the draft in the same chat. Only the main composer is a fallback.
export function chatComposerField() {
  const fields = Array.from(
    document.querySelectorAll<HTMLElement>('[data-chat-composer] [contenteditable="true"]')
  ).filter(canFocus)
  return fields.length === 1 ? fields[0] : fields.find((field) => field === document.activeElement)
}

// Save the actual field so returning cannot target a different chat.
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
        ? chatComposerField()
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

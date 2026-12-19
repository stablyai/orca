// A closed shadow root exposes only its host. Keep ambiguous focus with the guest.
const GUEST_EDITABLE_FOCUS_EXPRESSION = `(() => {
  let active = document.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  if (!active) return true
  const name = active.localName
  if (!active.shadowRoot && (name.includes('-') ||
    ['article', 'aside', 'blockquote', 'div', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'header', 'main', 'nav', 'p', 'section', 'span'].includes(name) ||
    (name === 'body' && active.matches(':focus')))) return true
  return active.isContentEditable === true ||
    ['INPUT', 'TEXTAREA', 'SELECT', 'IFRAME', 'FRAME', 'FENCEDFRAME', 'OBJECT', 'EMBED'].includes(active?.tagName)
})()`

/** A failed check counts as editable so the page keeps its key without an Orca action. */
export async function guestHasEditableFocus(guest: Electron.WebContents): Promise<boolean> {
  try {
    return (await guest.executeJavaScript(GUEST_EDITABLE_FOCUS_EXPRESSION)) !== false
  } catch {
    return true
  }
}

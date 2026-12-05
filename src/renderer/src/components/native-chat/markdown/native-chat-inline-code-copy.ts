const COPIED_FEEDBACK_MS = 1500
const INTERACTIVE_SELECTOR =
  'a, button, [role="link"], [role="button"], [data-native-chat-link-href]'

const feedbackTimers = new WeakMap<HTMLElement, number>()

/** The inline `<code>` a plain click should copy; links, fences and selections keep their own behavior. */
export function inlineCodeCopyTarget(event: React.MouseEvent<HTMLElement>): HTMLElement | null {
  if (
    event.button !== 0 ||
    event.detail > 1 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element)
  ) {
    return null
  }
  const code = event.target.closest('code')
  if (
    !(code instanceof HTMLElement) ||
    !event.currentTarget.contains(code) ||
    code.closest('pre') ||
    code.closest(INTERACTIVE_SELECTOR) ||
    code.querySelector(INTERACTIVE_SELECTOR) ||
    !code.textContent?.trim() ||
    window.getSelection()?.isCollapsed === false
  ) {
    return null
  }
  return code
}

export function copyInlineCode(code: HTMLElement, label: string): void {
  // Called inside the click so the web client's execCommand fallback keeps user activation.
  window.api.ui
    .writeClipboardText(code.textContent ?? '')
    .then(() => {
      window.clearTimeout(feedbackTimers.get(code))
      code.setAttribute('data-copied', label)
      feedbackTimers.set(
        code,
        window.setTimeout(() => {
          feedbackTimers.delete(code)
          code.removeAttribute('data-copied')
        }, COPIED_FEEDBACK_MS)
      )
    })
    .catch(() => {
      /* best-effort: clipboard can reject when unfocused */
    })
}

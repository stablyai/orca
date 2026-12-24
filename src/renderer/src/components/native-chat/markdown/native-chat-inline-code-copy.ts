const COPIED_FEEDBACK_MS = 1500
const INTERACTIVE_SELECTOR =
  'a, button, summary, [role="link"], [role="button"], [data-native-chat-link-href]'

const BUBBLE_GAP_PX = 4

let feedback: { bubble: HTMLElement; timer: number } | null = null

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

// Fixed on <body>, so table scrollers and clipped transcripts never clip it or grow a scrollbar.
function showCopiedBubble(code: HTMLElement, label: string): void {
  if (feedback) {
    window.clearTimeout(feedback.timer)
    feedback.bubble.remove()
  }
  const bubble = document.createElement('div')
  bubble.className = 'native-chat-inline-code-copied'
  bubble.textContent = label
  document.body.append(bubble)
  const anchor = code.getBoundingClientRect()
  const { width, height } = bubble.getBoundingClientRect()
  const above = anchor.top - BUBBLE_GAP_PX - height
  const left = anchor.left + anchor.width / 2 - width / 2
  bubble.style.top = `${above >= 0 ? above : anchor.bottom + BUBBLE_GAP_PX}px`
  bubble.style.left = `${Math.max(BUBBLE_GAP_PX, Math.min(left, window.innerWidth - width - BUBBLE_GAP_PX))}px`
  feedback = {
    bubble,
    timer: window.setTimeout(() => {
      bubble.remove()
      feedback = null
    }, COPIED_FEEDBACK_MS)
  }
}

export function copyInlineCode(code: HTMLElement, label: string): void {
  // Called inside the click so the web client's execCommand fallback keeps user activation.
  window.api.ui
    .writeClipboardText(code.textContent ?? '')
    .then(() => showCopiedBubble(code, label))
    .catch(() => {
      /* best-effort: clipboard can reject when unfocused */
    })
}

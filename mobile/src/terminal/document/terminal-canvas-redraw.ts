import type { TerminalDocumentTerminal } from './document-terminal-shape'

/**
 * Each terminal's host element with a way to draw it again at once. WebGL keeps a frame only for the
 * task that drew it, so whoever copies a terminal's canvas has to redraw it first.
 */
const redraws = new WeakMap<Element, () => void>()

export function registerTerminalRedraw(host: Element, term: TerminalDocumentTerminal): void {
  redraws.set(host, () => term._core?._renderService?.refreshRows?.(0, term.rows - 1, true))
}

export function terminalRedraw(element: Element): (() => void) | undefined {
  return redraws.get(element)
}

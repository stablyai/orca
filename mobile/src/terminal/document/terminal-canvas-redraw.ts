import type { TerminalDocumentTerminal } from './document-terminal-shape'

/**
 * Each terminal's host element with a way to draw it again at once. WebGL keeps a frame only for the
 * task that drew it, so whoever copies a terminal's canvas has to redraw it first. False while a
 * program holds its output back to draw a whole screen at once.
 */
const redraws = new WeakMap<Element, () => boolean>()

export function registerTerminalRedraw(host: Element, term: TerminalDocumentTerminal): void {
  redraws.set(host, () => {
    term._core?._renderService?.refreshRows?.(0, term.rows - 1, true)
    return !term.modes?.synchronizedOutputMode
  })
}

export function terminalRedraw(element: Element): (() => boolean) | undefined {
  return redraws.get(element)
}

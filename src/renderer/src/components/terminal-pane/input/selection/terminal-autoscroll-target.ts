import type { Terminal } from '@xterm/xterm'
import type { MiddleClickAutoscrollScrollTarget } from '@/hooks/app-commands/middle-click-autoscroll'
import { syncTerminalScrollIntentFromViewport } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'

type XtermAutoscrollTerminal = Pick<Terminal, 'element' | 'rows' | 'buffer' | 'scrollLines'>

/**
 * xterm 6 scrolls via its internal Scrollable driven through the public scrollLines API
 * (Viewport.scrollLines sets Scrollable scrollTop from lines * cell height); the legacy
 * .xterm-viewport element is unused, so DOM scrollTop writes on either element do nothing.
 */
export function resolveXtermAutoscrollTarget(
  terminal: XtermAutoscrollTerminal
): { element: HTMLElement; scrollTarget: MiddleClickAutoscrollScrollTarget } | null {
  const element =
    terminal.element?.querySelector<HTMLElement>('.xterm-scrollable-element') ??
    terminal.element ??
    null
  if (!element) {
    return null
  }
  const lineHeightPx = (): number =>
    terminal.rows > 0 && element.clientHeight > 0 ? element.clientHeight / terminal.rows : 0
  // Public scrollLines accepts integers only; carry fractional movement between writes
  // (a fresh adapter per session is what resets it on cancel or a new anchor).
  let pendingLines = 0
  const scrollTarget: MiddleClickAutoscrollScrollTarget = {
    read: () => {
      const lineHeight = lineHeightPx()
      const active = terminal.buffer.active
      if (lineHeight <= 0) {
        return { scrollLeft: 0, scrollTop: 0, maxScrollLeft: 0, maxScrollTop: 0 }
      }
      return {
        scrollLeft: 0,
        scrollTop: active.viewportY * lineHeight,
        maxScrollLeft: 0,
        maxScrollTop: Math.max(0, active.baseY) * lineHeight
      }
    },
    write: (position) => {
      const lineHeight = lineHeightPx()
      if (lineHeight <= 0) {
        return
      }
      const active = terminal.buffer.active
      pendingLines += position.scrollTop / lineHeight - active.viewportY
      const emitLines = Math.trunc(pendingLines)
      pendingLines -= emitLines
      if (emitLines !== 0) {
        terminal.scrollLines(emitLines)
        syncTerminalScrollIntentFromViewport(terminal)
      }
      // Re-read after emitting: an emitted scroll landing on an edge strands same-direction
      // pending movement that must not delay the reversal (or become a delayed jump).
      const after = terminal.buffer.active
      if (after.viewportY >= after.baseY && pendingLines > 0) {
        pendingLines = 0
      }
      if (after.viewportY <= 0 && pendingLines < 0) {
        pendingLines = 0
      }
    }
  }
  return { element, scrollTarget }
}

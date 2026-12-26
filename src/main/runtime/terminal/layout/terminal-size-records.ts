import { TerminalFreshLayoutGuards } from './terminal-fresh-layout-guards'
import type { PtyLayoutState } from './terminal-layout-state'

export type TerminalFitOverride = {
  mode: 'mobile-fit'
  cols: number
  rows: number
  previousCols: number | null
  previousRows: number | null
  updatedAt: number
  clientId: string
}

/** What sizes each terminal now. `onPtyExit` clears each map itself, in its own order; `resizeForClient` also writes here. */
export class TerminalSizeRecords {
  // `TerminalLayouts` alone sets these; every other trigger enqueues one.
  readonly layouts = new Map<string, PtyLayoutState>()

  // Keyed by stable PTY, not reissued handle; restart must drop them.
  readonly fitOverrides = new Map<string, TerminalFitOverride>()

  // The window's measured panes; a phone fit overwrites PTY sizes, which must not become the desktop's.
  readonly rendererSizes = new Map<string, { cols: number; rows: number }>()

  // The first subscribe creates the layout entry; until it applies, a missing entry does not mean exit.
  readonly freshLayouts = new TerminalFreshLayoutGuards()

  // A desktop fit makes the window remeasure every pane, sometimes at a wrong full width.
  private resizeSuppressedUntil = 0

  // Missing layout means exit, unless the first subscribe is about to create it.
  acceptsLayout(ptyId: string): boolean {
    return this.layouts.has(ptyId) || this.freshLayouts.has(ptyId)
  }

  // Suppress collateral renderer safeFit reports during the post-notification window.
  isResizeSuppressed(): boolean {
    return Date.now() < this.resizeSuppressedUntil
  }

  suppressResizesForMs(ms: number): void {
    this.resizeSuppressedUntil = Date.now() + ms
  }
}

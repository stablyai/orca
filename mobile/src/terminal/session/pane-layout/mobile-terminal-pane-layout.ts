import type { TerminalSplitLayout } from '../../../storage/preferences'
import type { TerminalFrame } from '../../webview/terminal-webview-messages'
import { getResponsiveLayoutMetrics } from '../../../layout/responsive-layout-metrics'

export type TerminalPaneViewport = {
  terminalFrameRef: { current: TerminalFrame | null }
  viewportRef: { current: { cols: number; rows: number } | null }
  viewportMeasuredRef: { current: boolean }
}

export function terminalPaneViewport(states: Map<string, TerminalPaneViewport>, handle: string) {
  let state = states.get(handle)
  if (!state) {
    state = {
      terminalFrameRef: { current: null },
      viewportRef: { current: null },
      viewportMeasuredRef: { current: false }
    }
    states.set(handle, state)
  }
  return state
}

/** `showAll` is a window wide enough for a grid: every open terminal of the session is a pane. */
export function resolveTerminalPaneHandles(
  active: string | null,
  pair: readonly string[] | null,
  available: readonly string[],
  showAll = false
): string[] {
  if (!active) {
    return []
  }
  if (!pair) {
    return [active]
  }
  if (showAll) {
    return available.includes(active) ? [...available] : [active, ...available]
  }
  const surviving = pair.filter((handle) => available.includes(handle))
  if (surviving.includes(active)) {
    return surviving.length === 2 ? surviving : [active]
  }
  const companion = surviving.find((handle) => handle !== active)
  return companion ? [active, companion] : [active]
}

/** Each terminal row's last terminal handle, kept while the row waits for a new one. */
export type TerminalRowHandles = ReadonlyMap<string, string>

/** A host that restarts a pane keeps its row and gives it a new terminal: the split follows the
 *  row, as the selected pane does. Returns the rows' handles and each replaced handle's successor. */
export function followTerminalRows(
  previous: TerminalRowHandles,
  rows: readonly { type: string; id: string; terminal?: string | null }[]
): { handles: TerminalRowHandles; replaced: ReadonlyMap<string, string> } {
  const handles = new Map<string, string>()
  const replaced = new Map<string, string>()
  for (const row of rows) {
    if (row.type !== 'terminal') {
      continue
    }
    const last = previous.get(row.id)
    if (typeof row.terminal !== 'string') {
      if (last) {
        handles.set(row.id, last)
      }
      continue
    }
    if (last && last !== row.terminal) {
      replaced.set(last, row.terminal)
    }
    handles.set(row.id, row.terminal)
  }
  return { handles, replaced }
}

export function withReplacedTerminalHandles(
  pair: readonly string[] | null,
  replaced: ReadonlyMap<string, string>
): readonly string[] | null {
  return pair?.some((handle) => replaced.has(handle))
    ? pair.map((handle) => replaced.get(handle) ?? handle)
    : pair
}

const SPLIT_ROW_MIN_WIDTH = 600
// Narrowest a pane gets before the row drops a column; half the width two readable panes share.
const PANE_MIN_WIDTH = SPLIT_ROW_MIN_WIDTH / 2

/** A window this narrow (a phone held upright) only splits into rows; columns of it are too narrow to read. */
export function windowFitsSideBySide(windowWidth: number): boolean {
  return windowWidth >= SPLIT_ROW_MIN_WIDTH
}

/** More than a pair only on a tablet canvas, so a landscape phone keeps its two-pane split. */
export function windowShowsPaneGrid(window: { width: number; height: number }): boolean {
  return getResponsiveLayoutMetrics(window.width, window.height).isWideLayout
}

function terminalPaneColumns(
  count: number,
  frame: TerminalFrame,
  layout: TerminalSplitLayout,
  window: { width: number; height: number }
): number {
  if (count < 2 || layout === 'stacked') {
    return 1
  }
  if (count === 2) {
    if (layout === 'side-by-side') {
      return windowFitsSideBySide(window.width) ? 2 : 1
    }
    // The pair keeps the shape rule it always had.
    return frame.width >= SPLIT_ROW_MIN_WIDTH && frame.width > frame.height ? 2 : 1
  }
  if (!windowShowsPaneGrid(window)) {
    return 1
  }
  const fitted = Math.max(1, Math.floor(frame.width / PANE_MIN_WIDTH))
  return layout === 'side-by-side'
    ? Math.min(count, fitted)
    : Math.min(Math.ceil(Math.sqrt(count)), fitted)
}

/** A pane's share of the pane frame, as fractions; a short last row stretches to leave no holes. */
export type TerminalPaneRect = { top: number; left: number; width: number; height: number }

export function terminalPaneRect(
  index: number,
  count: number,
  frame: TerminalFrame,
  layout: TerminalSplitLayout = 'auto',
  window = frame
): TerminalPaneRect {
  const columns = Math.min(terminalPaneColumns(count, frame, layout, window), count)
  const rows = Math.max(1, Math.ceil(count / columns))
  const row = Math.min(Math.floor(index / columns), rows - 1)
  const inRow = row === rows - 1 ? count - row * columns : columns
  return {
    top: row / rows,
    left: (index % columns) / inRow,
    width: 1 / inRow,
    height: 1 / rows
  }
}

export function keepsTerminalPaneVisible(handle: string, visible: readonly string[] = []): boolean {
  return visible.length > 1 && visible.includes(handle)
}

export function terminalPaneKeyboardLayout(
  frame: TerminalFrame,
  rect: TerminalPaneRect,
  keyboardInset: number
) {
  const remainingHeight = Math.max(0, frame.height - Math.max(0, keyboardInset))
  const originalHeight = frame.height * rect.height
  const height = remainingHeight * rect.height
  return {
    top: remainingHeight * rect.top,
    height,
    originalHeight,
    occlusion: originalHeight - height
  }
}

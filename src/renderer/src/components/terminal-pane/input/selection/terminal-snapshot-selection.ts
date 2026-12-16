import type { Terminal } from '@xterm/xterm'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { terminalSelectionExceedsPrimaryLimit } from './terminal-primary-selection-limit'

type Point = [number, number]
type SelectionService = {
  _model?: {
    isSelectAllActive: boolean
    selectionStart?: Point
    selectionEnd?: Point
    selectionStartLength: number
  }
  refresh: () => void
}
type TerminalWithSelection = Terminal & { _core?: { _selectionService?: SelectionService } }

// xterm's public select() removes the drag listeners. Preserve the same gesture across CSI 3J.
export function preserveSnapshotSelection(terminal: Terminal): (() => void) | undefined {
  const target: TerminalWithSelection = terminal
  const service = target._core?._selectionService
  if (!service?._model || typeof service.refresh !== 'function' || !terminal.buffer.active.baseY) {
    return
  }
  let restore: (() => void) | undefined
  // A press can arrive after enqueue and before xterm parses the replay.
  writeXtermParseBarrier(terminal, () => {
    restore = captureSelection(terminal, service)
  })
  return () => restore?.()
}

function captureSelection(terminal: Terminal, service: SelectionService): (() => void) | undefined {
  const model = service._model
  const start = model?.selectionStart
  const end = model?.selectionEnd
  const buffer = terminal.buffer.active
  const { cols, rows } = terminal
  const { baseY } = buffer
  if (
    !model ||
    !Array.isArray(start) ||
    Object.isFrozen(start) ||
    (end && (!Array.isArray(end) || Object.isFrozen(end))) ||
    model.isSelectAllActive ||
    model.selectionStartLength !== 0 ||
    buffer.type !== 'normal' ||
    !baseY ||
    terminalSelectionExceedsPrimaryLimit(terminal)
  ) {
    return
  }
  const startX = start[0]
  const startY = start[1]
  const endY = end?.[1] ?? startY
  const first = Math.min(startY, endY)
  const last = Math.max(startY, endY)
  if (first < baseY || last >= buffer.length) {
    return
  }
  const lines: { text: string; wrapped: boolean }[] = []
  for (let y = first; y <= last; y++) {
    const line = buffer.getLine(y)
    if (!line) {
      return
    }
    lines.push({ text: line.translateToString(true), wrapped: line.isWrapped })
  }
  return () => {
    if (
      service._model !== model ||
      model.selectionStart !== start ||
      model.isSelectAllActive ||
      terminal.buffer.active !== buffer ||
      terminal.cols !== cols ||
      terminal.rows !== rows ||
      start[0] !== startX ||
      start[1] !== startY - baseY ||
      (end && model.selectionEnd === end && end[1] !== endY - baseY)
    ) {
      return
    }
    for (const [offset, before] of lines.entries()) {
      const line = buffer.getLine(first + offset)
      if (
        !line ||
        line.isWrapped !== before.wrapped ||
        line.translateToString(true) !== before.text
      ) {
        return
      }
    }
    start[1] = startY
    if (end && model.selectionEnd === end) {
      end[1] = endY
    }
    service.refresh()
  }
}

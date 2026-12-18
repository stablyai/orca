import type { IBuffer, IDisposable, Terminal } from '@xterm/xterm'
import { safeTerminalScrollCall } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-buffer-snapshot'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { runGuardedWriteCompletionStep } from '@/lib/pane-manager/terminal-output/xterm-write-callback-guard'
import { guardParserHandler } from '../../emulation/terminal-parser-handler-guard'
import { terminalSelectionExceedsPrimaryLimit } from './terminal-primary-selection-limit'

type Point = [number, number]
type SelectionService = {
  _model?: {
    selectionStart?: Point
    selectionEnd?: Point
    isSelectAllActive: boolean
    selectionStartLength: number
  }
  refresh: () => void
}

function snapshotRow(buffer: IBuffer, y: number): (at: number, allowAppend?: boolean) => boolean {
  const row = y >= 0 && y < buffer.length ? buffer.getLine(y) : undefined
  const wrapped = row?.isWrapped
  const text = row?.translateToString(true)
  return (at, allowAppend = false) => {
    const next = at >= 0 && at < buffer.length ? buffer.getLine(at) : undefined
    if (!next || text === undefined) {
      return !next && text === undefined
    }
    const value = next.translateToString(true)
    return next.isWrapped === wrapped && (allowAppend ? value.startsWith(text) : value === text)
  }
}

function captureAnchor(buffer: IBuffer, y: number, hasText: boolean): () => number | undefined {
  const before = snapshotRow(buffer, y - 1)
  const anchor = snapshotRow(buffer, y)
  const after = snapshotRow(buffer, y + 1)
  const { baseY } = buffer
  const aligned = (at: number): boolean => before(at - 1) && after(at + 1)
  return () => {
    // Appends keep row numbers. Dropping history shifts every surviving row up.
    const original = y + Math.min(0, buffer.baseY - baseY)
    let found: number | undefined
    if (aligned(original)) {
      found = original
    } else {
      // If both happened, distinguish repeated prompts by their neighbors in the viewport.
      const end = Math.min(original, buffer.viewportY + (buffer.length - buffer.baseY))
      for (let at = buffer.viewportY; at < end; at++) {
        if (aligned(at)) {
          if (found !== undefined) {
            return
          }
          found = at
        }
      }
    }
    if (found === undefined) {
      return anchor(original) ? original : undefined
    }
    // A bare press has no selection text to compare after moving the points.
    return hasText || anchor(found, true) ? found : undefined
  }
}

// xterm's public select() ends the drag. Undo only the exact CSI 3J trim on the original points.
function captureSelection(terminal: Terminal, service: SelectionService): (() => void) | undefined {
  const model = service._model
  const start = model?.selectionStart
  const end = model?.selectionEnd
  const buffer = terminal.buffer.active
  const { baseY } = buffer
  if (
    !model ||
    model.isSelectAllActive ||
    !baseY ||
    !Array.isArray(start) ||
    (end && !Array.isArray(end)) ||
    terminalSelectionExceedsPrimaryLimit(terminal)
  ) {
    return
  }
  const [startX, startY] = start
  const [endX, endY] = end ?? start
  const length = model.selectionStartLength
  const text = terminal.getSelection()
  const locate = captureAnchor(buffer, startY, text.length > 0)
  return () => {
    if (
      service._model !== model ||
      model.isSelectAllActive ||
      start[0] !== startX ||
      start[1] !== startY - baseY ||
      (end && (end[0] !== endX || end[1] !== endY - baseY))
    ) {
      return
    }
    // xterm clamps a trimmed start to [0, 0] and drops both points for a trimmed end.
    if (end && endY < baseY) {
      if (model.selectionStart || model.selectionEnd) {
        return
      }
    } else if (
      model.selectionEnd !== end ||
      (startY < baseY
        ? model.selectionStart?.[0] !== 0 || model.selectionStart[1] !== 0
        : model.selectionStart !== start)
    ) {
      return
    }
    const y = locate()
    if (y === undefined || y < 0 || y + endY - startY < 0) {
      terminal.clearSelection()
      return
    }
    start[1] = y
    if (end) {
      end[1] = y + endY - startY
    }
    model.selectionStart = start
    model.selectionEnd = end
    model.selectionStartLength = length
    if (terminal.getSelection() === text) {
      service.refresh()
    } else {
      terminal.clearSelection()
    }
  }
}

// Capture at CSI 2J and finish in the same parse batch, before another mouse event.
export function preserveSnapshotSelection(
  terminal: Terminal,
  current: () => boolean
): (() => void) | undefined {
  const target: Terminal & { _core?: { _selectionService?: SelectionService } } = terminal
  const service = target._core?._selectionService
  if (!service?._model || typeof service.refresh !== 'function') {
    return
  }
  let stopped = false
  let painted: IDisposable | undefined
  let erase: IDisposable | undefined
  let changed: IDisposable | undefined
  const dispose = () => {
    stopped = true
    erase?.dispose()
    changed?.dispose()
    painted?.dispose()
  }
  const onErase = (params: (number | number[])[]): boolean => {
    if (params[0] !== 2 || painted) {
      return false
    }
    const { cols, rows } = terminal
    const buffer = terminal.buffer.active
    const pinned = buffer.baseY - buffer.viewportY
    const restore = captureSelection(terminal, service)
    // handleTrim is silent. An explicit clear, buffer switch or new selection wins.
    changed = terminal.onSelectionChange(dispose)
    painted = terminal.onWriteParsed(() => {
      dispose()
      runGuardedWriteCompletionStep('restore-snapshot-selection', () => {
        if (
          !current() ||
          terminal.buffer.active !== buffer ||
          buffer.type !== 'normal' ||
          terminal.cols !== cols ||
          terminal.rows !== rows
        ) {
          return
        }
        // A mouse event can beat the coordinator's bottom-offset restore.
        const viewport = Math.max(0, buffer.baseY - pinned)
        if (pinned > 0 && buffer.viewportY !== viewport) {
          safeTerminalScrollCall(() => terminal.scrollToLine(viewport))
        }
        restore?.()
      })
    })
    return false
  }
  const observeErase = (): void => {
    if (!stopped) {
      erase = terminal.parser.registerCsiHandler(
        { final: 'J' },
        guardParserHandler('snapshot-selection', onErase)
      )
    }
  }
  // An older queued write may also clear the screen.
  runGuardedWriteCompletionStep('queue-snapshot-selection', () => {
    writeXtermParseBarrier(terminal, () =>
      runGuardedWriteCompletionStep('snapshot-selection', observeErase)
    )
  })
  return dispose
}

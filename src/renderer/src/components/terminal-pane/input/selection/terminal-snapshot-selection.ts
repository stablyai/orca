import type { Terminal } from '@xterm/xterm'
import { getPrimarySelectionRevision } from '@/lib/clipboard/primary-selection/primary-selection'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { guardParserHandler } from '../../emulation/terminal-parser-handler-guard'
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

type SnapshotSelection = {
  shifted: () => boolean
  restore: () => boolean
  publish?: () => void
}

const pending = new WeakMap<Terminal, SnapshotSelection>()
let latestSelection = 0

type AutomaticCopyTargets = { primary: boolean; clipboard: boolean }
type StableSelectionReader = (read: () => void) => void

// A mouse release or a primary-selection timer can land between replay writes.
export function onStableTerminalSelectionChange(
  terminal: Terminal,
  getCopyTargets: () => AutomaticCopyTargets,
  publish: (whenStable: StableSelectionReader, targets: AutomaticCopyTargets) => void
) {
  let disposed = false
  const subscription = terminal.onSelectionChange(() => {
    const prior = pending.get(terminal)
    if (prior) {
      prior.publish = undefined
    }
    if (!terminal.hasSelection()) {
      return
    }
    const revision = ++latestSelection
    const enabled = getCopyTargets()
    if (!enabled.primary && !enabled.clipboard) {
      return
    }
    const primaryRevision = getPrimarySelectionRevision()
    const clipboardRevision =
      prior && enabled.clipboard ? window.api.ui.getClipboardWriteRevision() : undefined
    let deferred = false
    const whenStable: StableSelectionReader = (read) => {
      // Both clipboards are shared. A deferred release cannot supersede a newer pane’s copy.
      if (disposed || (deferred && revision !== latestSelection)) {
        return
      }
      const selection = pending.get(terminal)
      if (selection?.shifted()) {
        deferred = true
        selection.publish ??= () => whenStable(read)
        return
      }
      read()
    }
    whenStable(() => {
      // A later opt-in cannot authorize an earlier gesture.
      const current = deferred ? getCopyTargets() : enabled
      // An editor or an explicit Copy can publish without a new terminal selection.
      const readPrimary: StableSelectionReader = (read) =>
        whenStable(() => {
          if (!deferred || primaryRevision === getPrimarySelectionRevision()) {
            read()
          }
        })
      publish(readPrimary, {
        primary: enabled.primary && current.primary,
        clipboard:
          enabled.clipboard &&
          current.clipboard &&
          (!deferred || clipboardRevision === window.api.ui.getClipboardWriteRevision())
      })
    })
  })
  return {
    dispose() {
      disposed = true
      subscription.dispose()
    }
  }
}

// xterm's public select() removes the drag listeners. Preserve the same gesture across CSI 3J.
export function preserveSnapshotSelection(
  terminal: Terminal
): ((valid: boolean) => void) | undefined {
  const target: TerminalWithSelection = terminal
  const service = target._core?._selectionService
  if (!service?._model || typeof service.refresh !== 'function') {
    return
  }
  let selection: SnapshotSelection | undefined
  let finished = false
  let handler: { dispose(): void } | undefined
  // A drag can move even after the parse barrier. Capture immediately before replay's 2J + 3J.
  writeXtermParseBarrier(terminal, () => {
    if (finished) {
      return
    }
    let sawErase = false
    handler = terminal.parser?.registerCsiHandler?.(
      { final: 'J' },
      guardParserHandler('csi-snapshot-selection', (params) => {
        if (!sawErase && params[0] === 2) {
          sawErase = true
          selection = captureSelection(terminal, service)
          if (selection) {
            pending.set(terminal, selection)
          }
        }
        return false
      })
    )
  })
  return (valid) => {
    finished = true
    handler?.dispose()
    if (!selection || pending.get(terminal) !== selection) {
      return
    }
    pending.delete(terminal)
    if (valid && selection.restore()) {
      selection.publish?.()
    }
  }
}

function captureSelection(
  terminal: Terminal,
  service: SelectionService
): SnapshotSelection | undefined {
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
  const shifted = (): boolean => model.selectionStart === start && start[1] === startY - baseY
  const restore = (): boolean => {
    if (
      service._model !== model ||
      !shifted() ||
      model.isSelectAllActive ||
      terminal.buffer.active !== buffer ||
      terminal.cols !== cols ||
      terminal.rows !== rows ||
      start[0] !== startX ||
      (end && model.selectionEnd === end && end[1] !== endY - baseY)
    ) {
      return false
    }
    for (const [offset, before] of lines.entries()) {
      const line = buffer.getLine(first + offset)
      if (
        !line ||
        line.isWrapped !== before.wrapped ||
        line.translateToString(true) !== before.text
      ) {
        return false
      }
    }
    start[1] = startY
    if (end && model.selectionEnd === end) {
      end[1] = endY
    }
    service.refresh()
    return true
  }
  return { shifted, restore }
}

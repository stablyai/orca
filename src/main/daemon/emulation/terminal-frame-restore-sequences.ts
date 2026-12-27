import type { Terminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import {
  buildAbsoluteCursorRestoreSequence,
  CLOSE_OSC_LINK,
  readSavedCursorRegister,
  serializeCurrentPenState,
  type SavedCursorRegister
} from '../../../shared/terminal/replay/terminal-serialize-absolute-cursor'
import { buildTabStopRestoreSequence } from '../../../shared/terminal/replay/terminal-tab-stop-restore'

import type { TerminalModes } from '../protocol/terminal-modes'

export function buildFrameRestoreSnapshotFields(
  serializer: SerializeAddon,
  terminal: Terminal,
  modes: TerminalModes
): { frameRestoreAnsi?: string } {
  return modes.alternateScreen
    ? {
        frameRestoreAnsi: buildTerminalFrameRestoreSequences(
          serializer,
          terminal,
          modes,
          readSavedCursorRegister(terminal)
        )
      }
    : {}
}

function buildTerminalFrameRestoreSequences(
  serializer: SerializeAddon,
  terminal: Terminal,
  modes: TerminalModes,
  savedCursor: SavedCursorRegister | null
): string {
  const terminalModes = terminal.modes
  const livePen = serializeCurrentPenState(serializer, terminal)
  // The skipped frame would have cleared the background inherited from the shell.
  const seqs: string[] = [CLOSE_OSC_LINK, '\x1b[0m\x1b[?1049h\x1b[2J', livePen]
  if (terminalModes.applicationCursorKeysMode) {
    seqs.push('\x1b[?1h')
  }
  if (terminalModes.applicationKeypadMode) {
    seqs.push('\x1b[?66h')
  }
  if (terminalModes.bracketedPasteMode) {
    seqs.push('\x1b[?2004h')
  }
  if (terminalModes.insertMode) {
    seqs.push('\x1b[4h')
  }
  if (terminalModes.reverseWraparoundMode) {
    seqs.push('\x1b[?45h')
  }
  if (terminalModes.sendFocusMode) {
    seqs.push('\x1b[?1004h')
  }
  if (!terminalModes.wraparoundMode) {
    seqs.push('\x1b[?7l')
  }
  switch (modes.mouseTracking ? (modes.mouseTrackingMode ?? 'vt200') : 'none') {
    case 'x10':
      seqs.push('\x1b[?9h')
      break
    case 'vt200':
      seqs.push('\x1b[?1000h')
      break
    case 'drag':
      seqs.push('\x1b[?1002h')
      break
    case 'any':
      seqs.push('\x1b[?1003h')
      break
    case 'none':
      break
  }
  if (modes.sgrMousePixelsMode) {
    seqs.push('\x1b[?1016h')
  } else if (modes.sgrMouseMode) {
    seqs.push('\x1b[?1006h')
  }
  if (!terminalModes.showCursor) {
    seqs.push('\x1b[?25l')
  }
  // Alt keeps its own tab stops, which a repaint that skips the frame never redraws; HTS moves the cursor, so restore it after.
  seqs.push(buildTabStopRestoreSequence(terminal))
  seqs.push(
    buildAbsoluteCursorRestoreSequence(terminal, savedCursor, {
      restoreModesWithoutCursor: true,
      cursorSave: savedCursor ? serializer.serializeCursorSave() : undefined
    })
  )
  return seqs.join('')
}

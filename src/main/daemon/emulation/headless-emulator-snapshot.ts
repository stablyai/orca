import type { Terminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import {
  readSavedCursorRegister,
  serializeWithAbsoluteCursor
} from '../../../shared/terminal/replay/terminal-serialize-absolute-cursor'
import type { TerminalOscLinkRange } from '../../../shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import { collectHeadlessOscLinkRanges } from './headless-osc-link-ranges'
import { readTerminalModes } from './headless-emulator-modes'
import { buildRehydrateSequences } from './terminal-mode-rehydrate-sequences'
import { buildFrameRestoreSnapshotFields } from './terminal-frame-restore-sequences'
import { splitTerminalSnapshotAnsi } from './terminal-snapshot-ansi-buffers'

export function buildHeadlessSnapshotMetadata(
  terminal: Terminal,
  cwd: string | null,
  lastTitle: string | null
) {
  return {
    cols: terminal.cols,
    rows: terminal.rows,
    modes: readTerminalModes(terminal),
    cwd,
    lastTitle: lastTitle ?? undefined
  }
}

export function buildHeadlessTerminalSnapshot(
  terminal: Terminal,
  serializer: SerializeAddon,
  cwd: string | null,
  lastTitle: string | null,
  restoredOscLinks: TerminalOscLinkRange[],
  partialEscapeTail: string,
  opts: { scrollbackRows?: number } = {}
): TerminalSnapshot {
  const metadata = buildHeadlessSnapshotMetadata(terminal, cwd, lastTitle)
  const { modes } = metadata
  // Absolute cursor restore avoids wrap-pending drift; carry the saved register for DECRC.
  const serializedAnsi = serializeWithAbsoluteCursor(
    serializer,
    terminal,
    { scrollback: opts.scrollbackRows },
    readSavedCursorRegister(terminal)
  )
  const buffers = splitTerminalSnapshotAnsi(serializedAnsi, modes)
  return {
    ...buffers,
    oscLinks: collectHeadlessOscLinkRanges(terminal, opts.scrollbackRows, restoredOscLinks),
    rehydrateSequences: buildRehydrateSequences(modes, buffers.scrollbackAnsi),
    ...buildFrameRestoreSnapshotFields(serializer, terminal, modes),
    ...metadata,
    scrollbackLines: terminal.buffer.normal.length - terminal.rows,
    // Restore this last so the next live chunk completes the incomplete escape.
    ...(partialEscapeTail.length > 0 ? { pendingEscapeTailAnsi: partialEscapeTail } : {})
  }
}

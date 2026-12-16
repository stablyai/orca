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

// The vendored serializer keeps pen, cursor and wrapping state live across row batches.
declare module '@xterm/addon-serialize' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Module augmentation requires declaration merging.
  interface SerializeAddon {
    serializeIncremental(batchRows: number, scrollback?: number): Generator<undefined, string>
  }
}

export function* buildHeadlessTerminalSnapshot(
  terminal: Terminal,
  serializer: SerializeAddon,
  { cwd, lastTitle }: { cwd: string | null; lastTitle: string | null },
  restoredOscLinks: TerminalOscLinkRange[],
  partialEscapeTail: string,
  scrollbackRows?: number,
  incremental = false
): Generator<undefined, TerminalSnapshot> {
  const batchRows = incremental ? Math.max(1, Math.floor(16_384 / terminal.cols)) : undefined
  const serialized = batchRows
    ? yield* serializer.serializeIncremental(batchRows, scrollbackRows)
    : undefined
  const metadata = buildHeadlessSnapshotMetadata(terminal, cwd, lastTitle)
  const { modes } = metadata
  // Absolute cursor restore avoids wrap-pending drift; carry the saved register for DECRC.
  const serializedAnsi = serializeWithAbsoluteCursor(
    serializer,
    terminal,
    { scrollback: scrollbackRows },
    readSavedCursorRegister(terminal),
    { serialized }
  )
  return {
    ...splitTerminalSnapshotAnsi(serializedAnsi, modes),
    oscLinks: yield* collectHeadlessOscLinkRanges(
      terminal,
      scrollbackRows,
      restoredOscLinks,
      batchRows
    ),
    rehydrateSequences: buildRehydrateSequences(modes),
    ...buildFrameRestoreSnapshotFields(serializer, terminal, modes),
    ...metadata,
    scrollbackLines: terminal.buffer.normal.length - terminal.rows,
    // Restore this last so the next live chunk completes the incomplete escape.
    ...(partialEscapeTail.length > 0 ? { pendingEscapeTailAnsi: partialEscapeTail } : {})
  }
}

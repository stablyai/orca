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
    serializeIncremental(batchRows: number, scrollback?: number): Generator<string, string>
  }
}

export type SnapshotRowWriter = 'sync' | 'collect' | ((ansi: string) => Generator<void>)

export function* buildHeadlessTerminalSnapshot(
  terminal: Terminal,
  serializer: SerializeAddon,
  { cwd, lastTitle }: { cwd: string | null; lastTitle: string | null },
  restoredOscLinks: TerminalOscLinkRange[],
  partialEscapeTail: string,
  scrollbackRows?: number,
  writeRows: SnapshotRowWriter = 'sync'
): Generator<void, TerminalSnapshot> {
  const batchRows = writeRows === 'sync' ? undefined : Math.max(1, Math.floor(4096 / terminal.cols))
  let prefix = ''
  let serialized: string | undefined
  if (batchRows) {
    const rows = serializer.serializeIncremental(batchRows, scrollbackRows)
    let step = rows.next()
    while (!step.done) {
      if (typeof writeRows === 'function' && step.value) {
        yield* writeRows(step.value)
      } else {
        prefix += step.value
        yield
      }
      step = rows.next()
    }
    serialized = step.value
  }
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
  const buffers = splitTerminalSnapshotAnsi(serializedAnsi, modes)
  const normal = modes.alternateScreen ? 'scrollbackAnsi' : 'snapshotAnsi'
  buffers[normal] = prefix + buffers[normal]
  return {
    ...buffers,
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

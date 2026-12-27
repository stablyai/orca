import {
  readSavedCursorRegister,
  serializeWithAbsoluteCursor
} from '#shared/terminal/replay/terminal-serialize-absolute-cursor'

type PaneSnapshotSerializer = Parameters<typeof serializeWithAbsoluteCursor>[0]
type PaneSnapshotTerminal = Parameters<typeof serializeWithAbsoluteCursor>[1]

/** Serialize the mounted pane with its saved cursor register, as headless snapshots already do. */
export function serializePaneSnapshot(
  serializer: PaneSnapshotSerializer,
  terminal: PaneSnapshotTerminal,
  scrollbackRows: number | undefined
): string {
  return serializeWithAbsoluteCursor(
    serializer,
    terminal,
    { scrollback: scrollbackRows },
    readSavedCursorRegister(terminal)
  )
}

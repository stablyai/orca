import {
  DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
  normalizeDesktopTerminalScrollbackRows
} from '../../../../shared/terminal/replay/terminal-scrollback-policy'

let readConfiguredRows: (() => unknown) | null = null

/** Read at every replay, so a changed setting reaches running sessions. */
export function setHistoryRestoreScrollbackSource(read: (() => unknown) | null): void {
  readConfiguredRows = read
}

/** Rows a history replay keeps: the default, or more only for a user (or remote viewer) who raised the setting. */
export function historyRestoreScrollbackRows(viewerRows?: number): number {
  return Math.max(
    DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
    normalizeDesktopTerminalScrollbackRows(readConfiguredRows?.()),
    normalizeDesktopTerminalScrollbackRows(viewerRows)
  )
}

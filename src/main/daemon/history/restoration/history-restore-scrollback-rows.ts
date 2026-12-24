import {
  DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
  normalizeDesktopTerminalScrollbackRows
} from '../../../../shared/terminal/replay/terminal-scrollback-policy'

/** Every save and reveal replays this many rows in the app's main process, so it stays below the setting's own maximum. */
export const HISTORY_RESTORE_SCROLLBACK_ROWS_MAX = 10_000

let readConfiguredRows: (() => unknown) | null = null

/** Read at every replay, so a changed setting reaches running sessions. */
export function setHistoryRestoreScrollbackSource(read: (() => unknown) | null): void {
  readConfiguredRows = read
}

/** Rows a history replay keeps: the default, or more only for a user who raised the setting. */
export function historyRestoreScrollbackRows(): number {
  const configured = normalizeDesktopTerminalScrollbackRows(readConfiguredRows?.())
  return Math.min(
    HISTORY_RESTORE_SCROLLBACK_ROWS_MAX,
    Math.max(DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT, configured)
  )
}

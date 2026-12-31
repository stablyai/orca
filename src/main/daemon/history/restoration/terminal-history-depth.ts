import {
  DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
  normalizeDesktopTerminalScrollbackRows
} from '#shared/terminal/replay/terminal-scrollback-policy'

let readScrollbackSetting: () => unknown = () => undefined

export function readHistoryDepthFrom(read: () => unknown): void {
  readScrollbackSetting = read
}

/** Rows a saved history keeps. Shared by all its readers and writers: one that kept less would cut the files. */
export function historyDepthRows(): number {
  return Math.max(
    DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
    normalizeDesktopTerminalScrollbackRows(readScrollbackSetting())
  )
}

export function isDeepHistory(rows: number): boolean {
  return rows > DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
}

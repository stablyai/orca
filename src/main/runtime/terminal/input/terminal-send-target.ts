import { TerminalNotWritableError } from '../terminal-write-error'
import type { TerminalRecords } from '../records/terminal-records-contract'

export type TerminalSendTarget = {
  ptyId: string
  /** Known only from a pane: its process may be long gone. */
  paneOnly: boolean
}

/** The PTY a handle names right now, read without resolving or refusing the handle. */
export function readHandlePtyId(records: TerminalRecords, handle: string): string | undefined {
  return (
    records.getLivePtyForHandle(handle)?.pty.ptyId ??
    records.handles.get(handle)?.ptyId ??
    undefined
  )
}

export function resolveTerminalSendTarget(
  records: TerminalRecords,
  handle: string
): TerminalSendTarget {
  const live = records.getLivePtyForHandle(handle)
  if (live) {
    if (!live.pty.connected) {
      throw new TerminalNotWritableError('terminal_not_writable')
    }
    return { ptyId: live.pty.ptyId, paneOnly: false }
  }
  const { leaf } = records.getLiveLeafForHandle(handle)
  if (!leaf.writable || !leaf.ptyId) {
    throw new TerminalNotWritableError('terminal_not_writable')
  }
  return { ptyId: leaf.ptyId, paneOnly: true }
}

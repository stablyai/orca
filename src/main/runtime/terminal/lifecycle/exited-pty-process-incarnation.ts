import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** An ended PTY's own incarnation, read from its record; undefined when the handle must resolve as
 *  getTerminalProcessIncarnation, which re-issues the handle and so reads main's whole layout. */
export function exitedPtyProcessIncarnation(
  named: Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'incarnationId' | 'connected'> | undefined,
  structuredAuthority: boolean
): string | undefined {
  if (!named?.incarnationId || named.connected || structuredAuthority) {
    return undefined
  }
  return `${named.ptyId}:${named.incarnationId}`
}

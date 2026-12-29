import { TerminalHandleStaleError } from '../terminal-write-error'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type { TerminalHandleRecord } from './terminal-handle-records'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'

export type TerminalHandleLeavesHost = {
  getRecord(handle: string): TerminalHandleRecord | undefined
  getLeaf(tabId: string, leafId: string): RuntimeLeafRecord | undefined
  /** Restores a runtime-owned handle a renderer reload cleared. */
  repairHandle(handle: string, context?: TerminalIdentityReadContext): void
  isSleptLeafBinding(handle: string, leaf: RuntimeLeafRecord): boolean
}

/** The PTY behind a terminal handle, by the pane the handle names. */
export class TerminalHandleLeaves {
  constructor(private readonly host: TerminalHandleLeavesHost) {}

  resolve(handle: string): { ptyId: string | null } | null {
    const record = this.host.getRecord(handle)
    if (!record) {
      return null
    }
    if (record.tabId.startsWith('pty:')) {
      return { ptyId: record.ptyId }
    }
    const leaf = this.host.getLeaf(record.tabId, record.leafId)
    if (!leaf) {
      return null
    }
    return { ptyId: leaf.ptyId }
  }

  // Concrete-PTY handles cannot adopt later pane occupants; only pre-spawn handles may bind their first PTY (#7718).
  resolveLive(
    handle: string,
    context?: TerminalIdentityReadContext
  ): { ptyId: string | null } | null {
    // Repair runtime-owned handles cleared by renderer reload before reading their records.
    this.host.repairHandle(handle, context)
    const record = this.host.getRecord(handle)
    if (!record) {
      return null
    }
    if (record.tabId.startsWith('pty:')) {
      return { ptyId: record.ptyId }
    }
    const leaf = this.host.getLeaf(record.tabId, record.leafId)
    if (!leaf) {
      return null
    }
    if (
      record.ptyId !== null &&
      (leaf.ptyId !== record.ptyId || leaf.ptyGeneration !== record.ptyGeneration) &&
      !this.host.isSleptLeafBinding(handle, leaf) &&
      !(leaf.ptyId === null && record.ptyId !== null)
    ) {
      throw new TerminalHandleStaleError('terminal_handle_stale')
    }
    return { ptyId: leaf.ptyId }
  }
}

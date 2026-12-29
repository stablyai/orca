import type { OrchestrationMailboxTerminal } from './mailbox-owner'
import type { TerminalIdentitySource } from '../../../terminal/identity/terminal-identity-source'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../../terminal/records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'

export type OrchestrationMailboxTerminalsHost = {
  identity: Pick<
    TerminalIdentitySource,
    'ptys' | 'handles' | 'reverse' | 'incarnations' | 'leafHandles' | 'leaves'
  >
  getPtyForPaneKey(paneKey: string): RuntimePtyWorktreeRecord | null
  getPtyForHandle(handle: string): RuntimePtyWorktreeRecord
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  getLeafKey(tabId: string, leafId: string): string
  paneKeyOf(pty: RuntimePtyWorktreeRecord): string | null
}

/** Which live terminal orchestration types mail into, and the handle it is known by. */
export class OrchestrationMailboxTerminals {
  constructor(private readonly host: OrchestrationMailboxTerminalsHost) {}

  forPaneKey(paneKey: string): OrchestrationMailboxTerminal | null {
    const pty = this.host.getPtyForPaneKey(paneKey)
    return pty ? this.forPty(pty.ptyId) : null
  }

  /** The terminal orchestration points at its mail, whether or not a window pane shows it. */
  forPty(ptyId: string): OrchestrationMailboxTerminal | null {
    const pty = this.host.identity.ptys.get(ptyId)
    // Never issue here: a PTY awaiting its handle inventory gets mail once the exported handle is adopted.
    const handle = pty?.connected ? this.handleOf(ptyId) : undefined
    return pty && handle ? this.build(handle, pty) : null
  }

  forHandle(handle: string): OrchestrationMailboxTerminal | null {
    try {
      const pty = this.host.getPtyForHandle(handle)
      return pty.connected ? this.build(handle, pty) : null
    } catch {
      return null
    }
  }

  private build(
    handle: string,
    pty: RuntimePtyWorktreeRecord
  ): OrchestrationMailboxTerminal | null {
    const paneKeys = this.paneKeysOf(pty)
    const { ptyId, lastAgentStatus, lastAgentStatusObservedLive } = pty
    return paneKeys.length > 0
      ? { ptyId, handle, paneKeys, lastAgentStatus, lastAgentStatusObservedLive }
      : null
  }

  /** The handle a terminal is known by: its own, else the one its window pane issued. */
  private handleOf(ptyId: string): string | undefined {
    const handle =
      this.host.identity.reverse.get(ptyId) ??
      this.host.identity.incarnations.get(ptyId)?.handle ??
      this.host
        .getLeavesForPty(ptyId)
        .map((leaf) =>
          this.host.identity.leafHandles.get(this.host.getLeafKey(leaf.tabId, leaf.leafId))
        )
        .find((leafHandle) => leafHandle !== undefined)
    // A reload clears records but not the PTY's own handle; naming it needs no record repair.
    const unrecordedOwn =
      handle !== undefined &&
      !this.host.identity.handles.has(handle) &&
      handle === this.host.identity.reverse.get(ptyId)
    try {
      return handle && (unrecordedOwn || this.host.getPtyForHandle(handle).ptyId === ptyId)
        ? handle
        : undefined
    } catch {
      return undefined
    }
  }

  /** The panes Runs and Dispatches bind this terminal by: every window pane showing it, else the
   *  pane it records, unless another terminal holds or shares that pane (then no mail is typed). */
  private paneKeysOf(pty: RuntimePtyWorktreeRecord): string[] {
    const shownIn = this.host.getLeavesForPty(pty.ptyId)
    if (shownIn.length > 0) {
      return shownIn.map((leaf) => `${leaf.tabId}:${leaf.leafId}`)
    }
    const paneKey = this.host.paneKeyOf(pty)
    const pane = parsePaneKey(paneKey ?? '')
    if (
      !paneKey ||
      (pane && this.host.identity.leaves.get(this.host.getLeafKey(pane.tabId, pane.leafId))?.ptyId)
    ) {
      return []
    }
    // A retained predecessor and its replacement can both claim a pane no window shows.
    // Main-owned layout binds panes outside the record index, so only that build scans every PTY.
    const candidates = this.host.identity.ptys.keys()
    for (const otherId of candidates) {
      const other = this.host.identity.ptys.get(otherId)
      if (other && other !== pty && other.connected && this.host.paneKeyOf(other) === paneKey) {
        return []
      }
    }
    return [paneKey]
  }
}

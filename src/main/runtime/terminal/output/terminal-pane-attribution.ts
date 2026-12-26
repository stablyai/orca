import type { RuntimeTerminalAgentStatusEvent } from './terminal-agent-status-events'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { PtyPane } from '../surface/pty-pane-query'

export type TerminalAgentStatusTarget = Pick<
  RuntimeTerminalAgentStatusEvent,
  'source' | 'paneKey' | 'tabId' | 'worktreeId' | 'connectionId' | 'terminalHandle'
>

export type TerminalPaneAttributionHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLeaves(ptyId: string): readonly RuntimeLeafRecord[]
  paneKeyOf(leaf: RuntimeLeafRecord): string
  paneOf(pty: RuntimePtyWorktreeRecord | undefined): PtyPane
  terminalHandleOf(paneKey: string): string | undefined
  hasStatusListener(): boolean
}

/** Which panes the facts read from a PTY's output belong to. */
export class TerminalPaneAttribution {
  constructor(private readonly host: TerminalPaneAttributionHost) {}

  /** The panes a PTY's in-band status belongs to: its mounted leaves, else its own pane record. */
  statusTargets(ptyId: string): TerminalAgentStatusTarget[] {
    const targets = new Map<string, TerminalAgentStatusTarget>()
    const pty = this.host.getPty(ptyId)
    const connectionId = pty?.connectionId ?? null
    for (const leaf of this.host.getLeaves(ptyId)) {
      const paneKey = this.host.paneKeyOf(leaf)
      targets.set(paneKey, {
        source: 'mounted-leaf',
        paneKey,
        tabId: leaf.tabId,
        worktreeId: leaf.worktreeId,
        connectionId
      })
    }
    const recorded = targets.size === 0 && pty ? this.host.paneOf(pty) : null
    if (pty && recorded?.paneKey) {
      targets.set(recorded.paneKey, {
        source: 'pty-record',
        paneKey: recorded.paneKey,
        tabId: recorded.tabId ?? undefined,
        worktreeId: pty.worktreeId,
        connectionId
      })
    }
    // Why once per chunk and not per payload: the same lookup the renderer-facing IPC boundary
    // runs, and it is the pane's only durable join back to its terminal once the pane key moves.
    if (this.host.hasStatusListener()) {
      for (const target of targets.values()) {
        const terminalHandle = this.host.terminalHandleOf(target.paneKey)
        if (terminalHandle) {
          target.terminalHandle = terminalHandle
        }
      }
    }
    return [...targets.values()]
  }

  /** Same attribution resolution as statusTargets: prefer the
   *  first mounted leaf, fall back to the spawn-time PTY record binding. */
  sideEffectPane(ptyId: string): {
    worktreeId?: string
    tabId?: string
    paneKey?: string
    connectionId?: string | null
  } {
    const pty = this.host.getPty(ptyId)
    const connectionId = pty?.connectionId ?? null
    for (const leaf of this.host.getLeaves(ptyId)) {
      return {
        worktreeId: leaf.worktreeId,
        tabId: leaf.tabId,
        paneKey: this.host.paneKeyOf(leaf),
        connectionId
      }
    }
    const recorded = this.host.paneOf(pty)
    if (pty && recorded.paneKey) {
      return {
        worktreeId: pty.worktreeId,
        ...(recorded.tabId ? { tabId: recorded.tabId } : {}),
        paneKey: recorded.paneKey,
        connectionId
      }
    }
    return {}
  }
}

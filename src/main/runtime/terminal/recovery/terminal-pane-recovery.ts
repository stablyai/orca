// A pane whose relay lost its terminal, recreated in the workspace it runs in: a teammate's in their
// own (`holder`), after its handle and expired lease prove nothing else took it.
import { terminalLaunchFacts } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeTerminalResolvePane } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  teammateOfPty,
  type RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TerminalHandleRecord } from '../identity/terminal-handle-records'

export type TerminalPaneRecoveryHost = {
  getPaneKeyForHandle(handle: string): string | null
  getHandleRecord(handle: string): TerminalHandleRecord | undefined
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getWorktreeIdForHandle(handle: string): string | null
  getPtyForPane(paneKey: string): RuntimePtyWorktreeRecord | null
  resolvePane(paneKey: string, worktreeId: string): RuntimeTerminalResolvePane
  getRecentExpiredSshLease(
    worktreeId: string,
    tabId: string,
    leafId: string,
    ptyId: string
  ): object | null | undefined
  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  createTerminal(
    selector: string,
    options: {
      tabId: string
      leafId: string
      focus: false
      reopensPane: true
      holder: ReturnType<typeof teammateOfPty>
    }
  ): Promise<RuntimeTerminalCreate>
}

export class TerminalPaneRecovery {
  private readonly pendingByPane = new Map<string, Promise<RuntimeTerminalResolvePane>>()

  constructor(private readonly host: TerminalPaneRecoveryHost) {}

  /** Whether the caller's handle still names the pane it asks to recover. */
  private handleNamesRecoveredPane(
    handle: string,
    paneKey: string,
    worktreeId: string,
    pty: RuntimePtyWorktreeRecord
  ): boolean {
    const handlePaneKey = this.host.getPaneKeyForHandle(handle)
    if (handlePaneKey === paneKey) {
      return true
    }
    if (handlePaneKey !== null) {
      return false
    }
    // A pane-resolved handle may learn its connected replacement only after its own terminal ended; never spawn here.
    const staleRecord = this.host.getHandleRecord(handle)
    const stale = staleRecord?.ptyId ? this.host.getPty(staleRecord.ptyId) : undefined
    return (
      staleRecord?.issuedForPaneKey === paneKey &&
      !stale?.connected &&
      pty.connected &&
      this.host.getWorktreeIdForHandle(handle) === worktreeId
    )
  }

  async recover(
    paneKey: string,
    expectedWorktreeId: string,
    expectedHandle?: string
  ): Promise<RuntimeTerminalResolvePane> {
    const parsed = parsePaneKey(paneKey)
    const pty = this.host.getPtyForPane(paneKey)
    if (
      !parsed ||
      !pty ||
      !expectedHandle ||
      physicalWorkspaceOf(pty.worktreeId) !== expectedWorktreeId ||
      !this.handleNamesRecoveredPane(expectedHandle, paneKey, expectedWorktreeId, pty)
    ) {
      throw new Error('terminal_not_found')
    }
    const recoveryKey = `${expectedWorktreeId}\0${paneKey}`
    const pending = this.pendingByPane.get(recoveryKey)
    if (pending) {
      return pending
    }
    if (pty?.connected) {
      const current = this.host.resolvePane(paneKey, expectedWorktreeId)
      if (expectedHandle === undefined || current.handle !== expectedHandle) {
        return current
      }
      throw new Error('terminal_not_recoverable')
    }
    const expiredLease = this.host.getRecentExpiredSshLease(
      expectedWorktreeId,
      parsed.tabId,
      parsed.leafId,
      pty.ptyId
    )
    if (!expiredLease) {
      // Only an unsuperseded expired relay lease permits recreation; terminated/recycled/superseded ids must not adopt another process.
      throw new Error('terminal_not_recoverable')
    }
    // Expired leases and disconnected records prove only lost routing; live/unverifiable verdicts refuse duplicate spawns.
    // Do not require exited: host-certified exits terminate leases, while reachable not-found can follow relay restart (docs/agents-md-refs/ssh-execution-boundary.md).
    const liveness = this.host.getPtyLivenessVerdict(pty.ptyId)
    if (liveness?.status === 'unverifiable' || liveness?.status === 'live') {
      throw new Error('terminal_not_recoverable')
    }
    // Why: disconnected PTYs can reissue handles during graph cleanup; only a connected replacement satisfies the pane CAS.
    const recovery = this.host
      .createTerminal(`id:${expectedWorktreeId}`, {
        tabId: parsed.tabId,
        leafId: parsed.leafId,
        focus: false,
        // Replacing a pane its relay lost is no new work in the workspace.
        reopensPane: true,
        // A teammate's pane is replaced in their own workspace.
        holder: teammateOfPty(pty)
      })
      .then((terminal) => ({
        ...terminalLaunchFacts(terminal),
        handle: terminal.handle,
        tabId: parsed.tabId,
        leafId: parsed.leafId,
        ptyId: terminal.ptyId ?? null,
        worktreeId: expectedWorktreeId,
        ...(terminal.incarnationId ? { incarnationId: terminal.incarnationId } : {})
      }))
    this.pendingByPane.set(recoveryKey, recovery)
    const clearRecovery = (): void => {
      if (this.pendingByPane.get(recoveryKey) === recovery) {
        this.pendingByPane.delete(recoveryKey)
      }
    }
    void recovery.then(clearRecovery, clearRecovery)
    return recovery
  }
}

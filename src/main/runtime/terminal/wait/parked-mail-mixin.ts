import { OrcaRuntimeWithResolveExitWaiters } from './terminal-wait-settlements'
import { ParkedMailProbe } from './parked-mail-probe'
import { isMailboxTerminalTakingInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

type ParkedProbeTarget = { handle: string; reservedTypes?: ReadonlySet<string> }

/** Mail that arrives while a terminal is not taking input. A silent agent sends no next edge, so a
 *  closed gate needs a bounded re-probe; each attempt refreshes the agent's own rest report first. */
export abstract class OrcaRuntimeWithParkedMailProbe extends OrcaRuntimeWithResolveExitWaiters {
  private readonly parkedMailProbe = new ParkedMailProbe({
    attempt: (ptyId) => this.probeParkedMailEligibility(ptyId)
  })
  private readonly parkedProbeTargets = new Map<string, ParkedProbeTarget>()

  protected armParkedMailProbe(
    ptyId: string,
    handle: string,
    reservedTypes?: ReadonlySet<string>
  ): void {
    // Unknown programs never get typed into, so no probe is needed for them.
    if (!this.getPaneTerminalAgent(ptyId)) {
      return
    }
    this.parkedProbeTargets.set(ptyId, { handle, reservedTypes })
    this.parkedMailProbe.arm(ptyId)
  }

  protected override resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    this.parkedMailProbe.forget(ptyId)
    this.parkedProbeTargets.delete(ptyId)
    super.resolvePtyExitWaiters(pty, ptyId)
  }

  private probeParkedMailEligibility(ptyId: string): boolean {
    const target = this.parkedProbeTargets.get(ptyId)
    if (!target) {
      return false
    }
    try {
      const terminal = this.getOrchestrationMailboxTerminal(ptyId)
      if (!terminal || !this._orchestrationDb) {
        this.parkedProbeTargets.delete(ptyId)
        return false
      }
      if (!isMailboxTerminalTakingInput(terminal)) {
        this.adoptFreshHookRestForDelivery(ptyId, terminal.handle)
      }
      this.deliverPendingMessagesForHandle(target.handle, target.reservedTypes)
      const waiting = this.hasDeliverableMailForPty(ptyId)
      if (!waiting) {
        this.parkedProbeTargets.delete(ptyId)
      }
      return waiting
    } catch {
      // A probe that outlives its runtime (closed DB, torn-down PTY) stops rather than retries.
      this.parkedProbeTargets.delete(ptyId)
      return false
    }
  }

  /** A stale non-input status can outlive the agent's own rest report. A fresh main-agent hook row
   *  plus retained output with no blocked prompt proves the pane at rest; delivery gates still judge it. */
  private adoptFreshHookRestForDelivery(ptyId: string, handle: string): void {
    const pty = this.ptysById.get(ptyId)
    if (!pty?.connected || detectTerminalWaitBlockedReason(readTerminalWaitText(pty)) !== null) {
      return
    }
    const fresh = this.getFreshExplicitAgentStatusForHandle(handle, ptyId)
    if (fresh?.status !== 'idle' && fresh?.status !== 'working') {
      return
    }
    const title = pty.lastOscTitle ?? ''
    this.applyTrackedPtyTitle(ptyId, title, title, undefined, {
      statusOnly: true,
      status: fresh.status,
      deliverPendingMail: false
    })
  }
}

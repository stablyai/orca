import { OrcaRuntimeWithResolveExitWaiters } from './terminal-wait-settlements'
import { ParkedMailProbe } from './parked-mail-probe'
import { isMailboxTerminalTakingInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import { mergeDeferredReservedTypes } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

type ParkedProbeMailbox = ReadonlySet<string> | undefined

/** Mail that arrives while a terminal is not taking input. A silent agent sends no next edge, so a
 *  closed gate needs a bounded re-probe; each attempt refreshes the agent's own rest report first. */
export abstract class OrcaRuntimeWithParkedMailProbe extends OrcaRuntimeWithResolveExitWaiters {
  private readonly parkedMailProbe = new ParkedMailProbe({
    attempt: (ptyId) => this.probeParkedMailEligibility(ptyId)
  })
  /** Every mailbox waiting on the PTY: a coordinator can own several Runs, each with its own mail. */
  private readonly parkedProbeTargets = new Map<string, Map<string, ParkedProbeMailbox>>()

  protected armParkedMailProbe(
    ptyId: string,
    handle: string,
    reservedTypes?: ReadonlySet<string>
  ): void {
    // Unknown programs never get typed into, so no probe is needed for them.
    if (!this.getPaneTerminalAgent(ptyId)) {
      return
    }
    const targets = this.parkedProbeTargets.get(ptyId) ?? new Map<string, ParkedProbeMailbox>()
    targets.set(
      handle,
      mergeDeferredReservedTypes(targets.has(handle), targets.get(handle), reservedTypes)
    )
    this.parkedProbeTargets.set(ptyId, targets)
    this.parkedMailProbe.arm(ptyId)
  }

  protected override resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    this.parkedMailProbe.forget(ptyId)
    this.parkedProbeTargets.delete(ptyId)
    super.resolvePtyExitWaiters(pty, ptyId)
  }

  private probeParkedMailEligibility(ptyId: string): boolean {
    const targets = this.parkedProbeTargets.get(ptyId)
    if (!targets) {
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
      for (const [handle, reservedTypes] of targets) {
        this.deliverPendingMessagesForHandle(handle, reservedTypes)
      }
      const db = this._orchestrationDb
      // Ask about the handles this probe armed: hasDeliverableMailForPty infers its own mailbox list.
      const waiting = [...targets.keys()].some((mailbox) => db.hasUnreadMessages(mailbox))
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
    // The PTY's provider-generation floor rejects a predecessor's row the way other readers do.
    const fresh = this.getFreshExplicitAgentStatusForPty(handle, ptyId)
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

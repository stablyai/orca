import { OrcaRuntimeWithResolveExitWaiters } from './terminal-wait-settlements'
import { ParkedMailProbe } from './parked-mail-probe'
import {
  captureDeliveryIdle,
  restoreDeliveryIdle,
  writeDeliveryIdle,
  type DeliveryIdleSnapshot
} from './parked-mail-delivery-idle'
import { isMailboxTerminalTakingInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import { mergeDeferredReservedTypes } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { retainedPromptBlocks } from './blocked-tail-screen-clear'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  hookRestoredLeadTurnState,
  isSessionBoundaryEventName
} from '../../../../shared/agent-status/lifecycle/hook-lead-turn-state'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  carriedEndPredatesProcess,
  hookAgentForTerminalAgent
} from '../../../agent-hooks/server/restored-agent-status'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

type ParkedProbeMailbox = ReadonlySet<string> | undefined

/** Mail that arrives while a terminal is not taking input. A silent agent sends no next edge, so a
 *  closed gate needs a bounded re-probe; each attempt refreshes the agent's own rest report first. */
export abstract class OrcaRuntimeWithParkedMailProbe extends OrcaRuntimeWithResolveExitWaiters {
  private readonly parkedMailProbe = new ParkedMailProbe({
    attempt: (ptyId) => this.probeParkedMailEligibility(ptyId),
    exhausted: (ptyId) => {
      // A pointer write still in flight owns the adopted idle; its outcome restores or clears it.
      if (!this.orchestrationMailboxPointerDelivery.hasFlight(ptyId)) {
        this.restoreParkedMailIdle(ptyId)
      }
      this.parkedProbeTargets.delete(ptyId)
    }
  })
  /** Every mailbox waiting on the PTY: a coordinator can own several Runs, each with its own mail. */
  private readonly parkedProbeTargets = new Map<string, Map<string, ParkedProbeMailbox>>()
  /** A delivery probe that ended without a write no longer owns an adopted idle. */
  private readonly onDeliveryProbeAbandoned = (ptyId: string): void =>
    this.abandonParkedMailIdle(ptyId)
  /** A delivery-only idle waiting for its pointer write; a refused write restores it. */
  private readonly adoptedDeliveryIdle = new Map<string, DeliveryIdleSnapshot>()

  protected armParkedMailProbe(
    ptyId: string,
    handle: string,
    reservedTypes?: ReadonlySet<string>
  ): void {
    // Any recognized agent can be probed; an unknown program is never typed into, so it never arms.
    if (!this.getPaneTerminalAgent(ptyId)) {
      return
    }
    const existing = this.parkedProbeTargets.get(ptyId)
    const targets = existing ?? new Map<string, ParkedProbeMailbox>()
    const added = !targets.has(handle)
    targets.set(
      handle,
      mergeDeferredReservedTypes(targets.has(handle), targets.get(handle), reservedTypes)
    )
    this.parkedProbeTargets.set(ptyId, targets)
    this.orchestrationMailboxDeliveryTarget.setProbeAbandonedListener(this.onDeliveryProbeAbandoned)
    // A mailbox armed while a chain is already running gets its own bounded schedule.
    if (existing && added) {
      this.parkedMailProbe.forget(ptyId)
    }
    this.parkedMailProbe.arm(ptyId)
  }

  protected override resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    this.parkedMailProbe.forget(ptyId)
    this.parkedProbeTargets.delete(ptyId)
    this.adoptedDeliveryIdle.delete(ptyId)
    super.resolvePtyExitWaiters(pty, ptyId)
  }

  private async probeParkedMailEligibility(ptyId: string): Promise<boolean> {
    const targets = this.parkedProbeTargets.get(ptyId)
    if (!targets) {
      return false
    }
    let adopted: DeliveryIdleSnapshot | null = null
    try {
      const db = this._orchestrationDb
      const terminal = this.getOrchestrationMailboxTerminal(ptyId)
      if (!terminal || !db) {
        this.restoreParkedMailIdle(ptyId)
        this.dropProbeTargets(ptyId, targets)
        return false
      }
      // Only mail still owned by this terminal and still waiting for delivery keeps the probe alive.
      const waiting = [...targets].filter(
        ([handle]) =>
          this.waitingForDelivery(handle) &&
          this.orchestrationMailboxOwner.resolve(terminal, handle, { routeDirectMail: false }) !==
            null
      )
      if (waiting.length === 0) {
        // Routed mail can still be on an async PTY probe before its write; keep the adopted idle until it settles.
        if (this.orchestrationMailboxDeliveryTarget.hasPendingProbe(ptyId)) {
          return true
        }
        this.restoreParkedMailIdle(ptyId)
        this.dropProbeTargets(ptyId, targets)
        return false
      }
      adopted = isMailboxTerminalTakingInput(terminal)
        ? null
        : await this.adoptFreshHookRestForDelivery(ptyId, terminal.handle)
      if (adopted) {
        this.adoptedDeliveryIdle.set(ptyId, adopted)
      }
      for (const [handle, reservedTypes] of waiting) {
        this.deliverPendingMessagesForHandle(handle, reservedTypes)
      }
      // Routed mail can be waiting on an async PTY probe; keep its target and snapshot until the outcome.
      const pending = this.orchestrationMailboxDeliveryTarget.hasPendingProbe(ptyId)
      for (const [handle, reservedTypes] of waiting) {
        if (this.waitingForDelivery(handle)) {
          continue
        }
        // The direct address no longer holds the mail: move the probe to the mailbox that now does,
        // even while its delivery probe is still pending.
        const routed = this.orchestrationMailboxOwner.resolve(terminal, handle)
        if (routed && routed !== handle && this.waitingForDelivery(routed)) {
          targets.set(
            routed,
            mergeDeferredReservedTypes(targets.has(routed), targets.get(routed), reservedTypes)
          )
        }
        if (!pending) {
          targets.delete(handle)
        }
      }
      // A flight or probe still owns the adopted idle; only a settled delivery without one releases it.
      if (
        this.adoptedDeliveryIdle.has(ptyId) &&
        !this.orchestrationMailboxPointerDelivery.hasFlight(ptyId) &&
        !this.orchestrationMailboxDeliveryTarget.hasPendingProbe(ptyId)
      ) {
        this.restoreParkedMailIdle(ptyId)
      }
      if (targets.size === 0) {
        if (!this.orchestrationMailboxPointerDelivery.hasFlight(ptyId)) {
          this.restoreParkedMailIdle(ptyId)
        }
        this.dropProbeTargets(ptyId, targets)
      }
      return targets.size > 0
    } catch (error) {
      if (
        this.adoptedDeliveryIdle.has(ptyId) &&
        !this.orchestrationMailboxPointerDelivery.hasFlight(ptyId)
      ) {
        this.restoreParkedMailIdle(ptyId)
      }
      const pty = this.ptysById.get(ptyId)
      if (pty?.connected) {
        console.warn('[orchestration] parked mail probe stopped', ptyId, error)
      }
      this.dropProbeTargets(ptyId, targets)
      return false
    }
  }

  private dropProbeTargets(ptyId: string, targets: Map<string, ParkedProbeMailbox>): void {
    if (this.parkedProbeTargets.get(ptyId) === targets) {
      this.parkedProbeTargets.delete(ptyId)
    }
  }

  private waitingForDelivery(handle: string): boolean {
    const db = this._orchestrationDb
    return (
      !!db &&
      (db.getPendingMailboxPointerMessages(handle).length > 0 ||
        db.getUndeliveredUnreadSequence(handle, {}) !== undefined)
    )
  }

  /** A stale non-input status can outlive the agent's own rest report. When the lead is at rest and
   *  the retained output holds no blocked prompt, let delivery try; the gates still judge the write. */
  private async adoptFreshHookRestForDelivery(
    ptyId: string,
    handle: string
  ): Promise<DeliveryIdleSnapshot | null> {
    const pty = this.ptysById.get(ptyId)
    if (!pty?.connected) {
      return null
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const incarnationId = pty.incarnationId
    const observedAt = pty.lastAgentStatusObservationSequence ?? null
    const agent = this.getPaneTerminalAgent(ptyId)
    if (
      retainedPromptBlocks(
        isTuiAgent(agent) ? agent : null,
        readTerminalWaitText(pty),
        this.readCaughtUpRuledScreen(ptyId)?.lines ?? null
      )
    ) {
      return null
    }
    // The PTY's provider-generation floor rejects a predecessor's row the way other readers do.
    const fresh = this.getFreshExplicitAgentStatusForPty(handle, ptyId)
    if (fresh) {
      const boundaryRest =
        fresh.status === 'idle' &&
        fresh.sessionBoundary === true &&
        (fresh.turnEndCarried === true ||
          fresh.turnEndedAt === undefined ||
          isSessionBoundaryEventName(fresh.hookEventName))
      if (
        boundaryRest ||
        fresh.mainAgentWorkingStartedAt !== null ||
        (fresh.status !== 'idle' && fresh.status !== 'working')
      ) {
        return null
      }
      return this.applyDeliveryIdle(ptyId)
    }
    // A reattached pane's hydrated row is not a live observation; the saved report still proves its rest.
    let restored: Awaited<ReturnType<typeof agentHookServer.readRestoredAgentStatus>> = null
    for (const paneKey of this.collectAgentStatusPaneKeysForPty(ptyId)) {
      restored = await agentHookServer.readRestoredAgentStatus(paneKey)
      if (restored) {
        break
      }
    }
    // The await can span a respawn, a successor process or a newer live status; never overwrite them.
    if (
      this.ptysById.get(ptyId) !== pty ||
      !pty.connected ||
      pty.incarnationId !== incarnationId ||
      this.getPtyLifecycleGeneration(ptyId) !== generation ||
      (pty.lastAgentStatusObservationSequence ?? null) !== observedAt
    ) {
      return null
    }
    const currentAgent = this.getPaneTerminalAgent(ptyId)
    if (
      retainedPromptBlocks(
        isTuiAgent(currentAgent) ? currentAgent : null,
        readTerminalWaitText(pty),
        this.readCaughtUpRuledScreen(ptyId)?.lines ?? null
      )
    ) {
      return null
    }
    if (
      !restored ||
      hookRestoredLeadTurnState(restored) !== 'done' ||
      (restored.mainAgent?.state ?? restored.state) !== 'done'
    ) {
      return null
    }
    if (
      restored.agentType !== undefined &&
      restored.agentType !== 'unknown' &&
      restored.agentType !== hookAgentForTerminalAgent(currentAgent)
    ) {
      return null
    }
    if (carriedEndPredatesProcess(restored, this.terminalRunFacts.readProcessStartedAt(ptyId))) {
      return null
    }
    return this.applyDeliveryIdle(ptyId)
  }

  /** An accepted pointer write keeps the delivery-only idle. */
  protected clearParkedMailIdle(ptyId: string): void {
    this.adoptedDeliveryIdle.delete(ptyId)
  }

  /** The delivery probe ended with no pointer write (the PTY is gone or a shell owns it). */
  protected abandonParkedMailIdle(ptyId: string): void {
    if (!this.orchestrationMailboxPointerDelivery.hasFlight(ptyId)) {
      this.restoreParkedMailIdle(ptyId)
    }
  }

  /** A refused pointer write reopens the pre-adoption status. */
  protected restoreParkedMailIdle(ptyId: string): void {
    const snapshot = this.adoptedDeliveryIdle.get(ptyId)
    if (!snapshot) {
      return
    }
    this.adoptedDeliveryIdle.delete(ptyId)
    this.restoreDeliveryIdle(ptyId, snapshot)
  }

  /** Delivery-only idle: never publish prompt-lifecycle, observe-edge or working-clock evidence. */
  private applyDeliveryIdle(ptyId: string): DeliveryIdleSnapshot | null {
    this.restoreParkedMailIdle(ptyId)
    const pty = this.ptysById.get(ptyId)
    if (!pty?.connected) {
      return null
    }
    const leaves = this.getLeavesForPty(ptyId)
    const snapshot = captureDeliveryIdle(pty, leaves)
    writeDeliveryIdle(pty, leaves)
    // A draft, dialog or unsettled screen refuses delivery; do not leave its shared status changed.
    try {
      if (this.deliveryRefusal(ptyId) !== null) {
        restoreDeliveryIdle(pty, leaves, snapshot)
        return null
      }
    } catch (error) {
      restoreDeliveryIdle(pty, leaves, snapshot)
      throw error
    }
    return snapshot
  }

  private restoreDeliveryIdle(ptyId: string, snapshot: DeliveryIdleSnapshot): void {
    const pty = this.ptysById.get(ptyId)
    if (pty !== snapshot.pty) {
      return
    }
    restoreDeliveryIdle(pty, this.getLeavesForPty(ptyId), snapshot)
  }
}

import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { readOverdueKeyAt } from '../../terminal/wait/terminal-delivery-hold'
import type { TerminalTurnStopTarget } from '../../terminal/stop/terminal-turn-stops'
import {
  AntigravityMailAnnouncementDismissals,
  type AntigravityMailAnnouncementDismissDeps
} from '../../terminal/wait/antigravity-mail-announcement-dismiss'
import {
  prepareStatuslessMailForDelivery,
  type StatuslessMailAdmissionDeps
} from '../../terminal/wait/statusless-agent-mail-readiness'
import { TerminalDeliveryRecheck } from '../../terminal/wait/terminal-delivery-recheck'
import type { AgentMailDeps } from './agent-mail-contract'
import type { MailRecipients } from './mail-recipients'
import type { OrchestrationMailboxNotificationCoordinator } from './notifications/mailbox-notification-coordinator'
import type { RestoredMailRedrive } from './notifications/restored-mail-redrive'
import { isMailboxTerminalTakingInput } from './routing/mailbox-owner'
import type { RuntimeMessageWaiter } from './runtime-message-waiters'
import type { TerminalMailAdmission } from './terminal-mail-admission'
import type { OrchestrationMailboxPointerDelivery } from './terminal-pointer/mailbox-pointer-delivery'
import type { DeferredReservedTypesByMailbox } from './terminal-pointer/mailbox-pointer-state'

/** A stalled program can miss a repaint; a silent one must not be asked for ever. */
const MAX_REPAINTS_PER_KEY = 5
const FIRST_REPAINT_RETRY_MS = 3_000

type Reserved = DeferredReservedTypesByMailbox

type TerminalMailRoutes = {
  recipients: MailRecipients
  pointers: OrchestrationMailboxPointerDelivery<RuntimeMessageWaiter>
  notifications: OrchestrationMailboxNotificationCoordinator<RuntimeMessageWaiter>
  restoredRedrive: Pick<RestoredMailRedrive, 'taken'>
}

/** Offers a terminal its mail, and offers it again once whatever refused it has cleared. */
export class TerminalMailDelivery {
  readonly recheck: TerminalDeliveryRecheck
  readonly antigravityDismissals: AntigravityMailAnnouncementDismissals
  /** How often each terminal was asked to draw the undrawn key typed at `keyAt`. */
  private readonly keyRepaints = new WeakMap<
    RuntimePtyWorktreeRecord,
    { keyAt: number; asks: number; askedAt: number }
  >()
  private readonly statuslessAgents: StatuslessMailAdmissionDeps &
    AntigravityMailAnnouncementDismissDeps

  constructor(
    private readonly deps: AgentMailDeps,
    private readonly admission: TerminalMailAdmission,
    private readonly routes: TerminalMailRoutes
  ) {
    const { records, output, agents, screens } = deps
    this.recheck = new TerminalDeliveryRecheck({
      readTextOutputAt: (ptyId) => records.ptysById.get(ptyId)?.lastTextOutputAt,
      readOutputClockAt: (ptyId) => agents.reattachedAgentStatus.readOutputClockAt(ptyId),
      subscribeToData: (ptyId, listener) => output.subscribeToTerminalData(ptyId, listener),
      requestRepaint: (ptyId) => this.requestRepaint(ptyId),
      requestProviderScreen: (ptyId, onScreen) =>
        screens.trustedScreens.requestForDelivery(ptyId, onScreen),
      hasDeliverableMail: (ptyId, reserved) => this.hasDeliverableMail(ptyId, reserved),
      getHold: (ptyId) => admission.screenHold(ptyId),
      deliver: (ptyId, reserved) => this.deliverForPty(ptyId, reserved)
    })
    this.antigravityDismissals = new AntigravityMailAnnouncementDismissals(output)
    this.statuslessAgents = this.statuslessAgentAdmission()
  }

  private requestRepaint(ptyId: string): void {
    const { records, agents, ptyHost } = this.deps
    const { reattachedAgentStatus } = agents
    const pty = records.ptysById.get(ptyId)
    const keyAt = readOverdueKeyAt(
      records.terminalRunFacts,
      ptyId,
      reattachedAgentStatus.readOutputClockAt(ptyId)
    )
    if (!pty || keyAt === null) {
      reattachedAgentStatus.requestRepaint(ptyId)
      return
    }
    const last = this.keyRepaints.get(pty)
    const { asks, askedAt } = last?.keyAt === keyAt ? last : { asks: 0, askedAt: 0 }
    // Each ask waits twice as long as the one before.
    if (
      asks >= MAX_REPAINTS_PER_KEY ||
      (asks > 0 && Date.now() - askedAt < FIRST_REPAINT_RETRY_MS * 2 ** (asks - 1))
    ) {
      return
    }
    this.keyRepaints.set(pty, { keyAt, asks: asks + 1, askedAt: Date.now() })
    // False means no host was asked, as while a phone sizes the terminal, so a later ask may be.
    void ptyHost.ptyController
      ?.requestRepaint?.(ptyId)
      .then((asked) => asked || this.keyRepaints.delete(pty))
  }

  /** Points a terminal at its mail once it takes input and is settled; a refusal arms the recheck. */
  deliverForHandle(handle: string, reservedTypes?: ReadonlySet<string>): void {
    try {
      this.prepareStatuslessRecipient(handle, reservedTypes)
    } catch {
      // Delivery below retains its existing recovery for an unreadable target.
    }
    this.routes.restoredRedrive.taken(handle)
    this.routes.notifications.deliverForHandle(handle, reservedTypes)
  }

  deliverForPty(ptyId: string, reservedByMailbox?: Reserved): void {
    // A PTY edge (title/exit-disproof) retries parked mail without lifting its parked reservations.
    const reserved = reservedByMailbox ?? this.recheck.getReserved(ptyId)
    if (this.recheck.waitsForLock(ptyId)) {
      return
    }
    try {
      this.offerToPty(ptyId, reserved)
    } catch (error) {
      // Terminal output and timers lead here, where an uncaught error would end Orca.
      this.recheck.retryFailedWrite(ptyId, error)
    }
  }

  private offerToPty(ptyId: string, reserved: Reserved | undefined): void {
    const { recipients, pointers, notifications } = this.routes
    prepareStatuslessMailForDelivery(ptyId, this.statuslessAgents, {
      freshTrigger: false,
      reservedByMailbox: reserved,
      onIdentified: (merged) => this.deliverForPty(ptyId, merged)
    })
    const terminal = recipients.terminals.forPty(ptyId)
    if (!terminal) {
      return
    }
    const resumed = pointers.resumeDeferredEnter(
      terminal,
      () => this.recheck.clear(ptyId),
      () => this.recheck.arm(ptyId, reserved)
    )
    if (
      resumed === 'none' &&
      isMailboxTerminalTakingInput(terminal) &&
      this.checkSettled(ptyId, reserved, true) === true
    ) {
      notifications.deliverForTerminal(terminal, reserved)
    }
  }

  /** The ordinary pass for the PTY, as a refusal's recheck runs it; only a PTY already gone sends
   *  the mailbox through its current owner. Nothing parked behind the hold, so nothing is taken. */
  redeliverAfterTurnStop(target: TerminalTurnStopTarget): boolean {
    const pty = this.deps.records.ptysById.get(target.ptyId)
    if (!pty) {
      this.deliverForHandle(target.mailbox)
      return true
    }
    if (!pty.connected) {
      return false
    }
    this.deliverForPty(target.ptyId)
    return true
  }

  /** Rechecks a refusal once, since quiet may settle a terminal without another edge from its PTY. */
  checkSettled(
    ptyId: string,
    reserved?: Reserved,
    deliveryTakesOver = false
  ): boolean | 'stopping' {
    const refusal = this.admission.refusal(ptyId, deliveryTakesOver)
    if (refusal === null) {
      this.recheck.clear(ptyId)
      return true
    }
    // A Stop's hold redelivers when it ends; a recheck meanwhile would only refuse again.
    if (refusal !== 'no-terminal' && refusal.kind === 'stopping') {
      return 'stopping'
    }
    this.recheck.arm(ptyId, reserved)
    return false
  }

  private hasDeliverableMail(ptyId: string, reservedByMailbox?: Reserved): boolean {
    const { recipients, pointers, notifications } = this.routes
    const terminal = recipients.terminals.forPty(ptyId)
    return (
      !!terminal &&
      (pointers.hasDeferredEnter(ptyId) ||
        notifications.hasDeliverableMail(terminal, reservedByMailbox))
    )
  }

  /** An agent that reports no status is read as idle first, or the delivery that follows refuses it. */
  private prepareStatuslessRecipient(handle: string, reservedTypes?: ReadonlySet<string>): void {
    const { deliveryTarget, mailboxOwner } = this.routes.recipients
    const terminal = deliveryTarget.resolveTerminal(handle)
    if (!terminal) {
      return
    }
    const mailbox = mailboxOwner.resolve(terminal, handle, { routeDirectMail: false }) ?? handle
    prepareStatuslessMailForDelivery(terminal.ptyId, this.statuslessAgents, {
      freshTrigger: true,
      reservedByMailbox: new Map([[mailbox, reservedTypes]]),
      onIdentified: (merged) => this.deliverForPty(terminal.ptyId, merged)
    })
  }

  private statuslessAgentAdmission(): StatuslessMailAdmissionDeps &
    AntigravityMailAnnouncementDismissDeps {
    const { records, ptyHost, agents, ingestion } = this.deps
    return {
      ...this.admission.quietComposer,
      getPty: (ptyId) => records.ptysById.get(ptyId),
      getController: () => ptyHost.ptyController,
      hasDeliverableMail: (ptyId, reserved) => this.hasDeliverableMail(ptyId, reserved),
      hasActiveFlight: (ptyId) => this.routes.pointers.hasFlight(ptyId),
      isPtyStopRequested: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
      intentionalPtyStops: records.intentionalPtyStops,
      ptyDeliveryHold: (ptyId) => this.admission.screenHold(ptyId),
      readLaunchedAgentForeground: (ptyId, agent) =>
        agents.readLaunchedAgentForeground(ptyId, agent),
      refreshForegroundAgent: (ptyId) => agents.ptyForegroundAgent.refresh(ptyId),
      isAgentSettledForDelivery: (ptyId) => this.admission.isSettled(ptyId),
      markLiveIdleWithoutDelivering: (ptyId, title) =>
        void ingestion().applyTrackedPtyTitle(ptyId, title, title, undefined, {
          statusOnly: true,
          status: 'idle',
          deliverPendingMail: false
        }),
      armDeliveryRecheck: (ptyId, reserved) => this.recheck.arm(ptyId, reserved),
      armDeliveryRecheckOnQuietText: (ptyId, settled, reserved) =>
        this.recheck.armOnQuietText(ptyId, settled, reserved),
      discoveryRetries: this.recheck.discoveryRetries,
      dismissals: this.antigravityDismissals
    }
  }
}

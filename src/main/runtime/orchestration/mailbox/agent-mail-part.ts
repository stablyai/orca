import { botGroupOfRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import * as BotHosts from '../../construction/lazy-bot-runtime-hosts'
import type { TerminalTurnStopTarget } from '../../terminal/stop/terminal-turn-stops'
import { LazyPeerMailRelay } from '../federation/peer-mail/lazy-peer-mail-relay'
import type { PeerServerAnswerStatus } from '../federation/peer-mail/peer-mail-relay'
import { reconsiderCreatorRest } from '../workers/turn-stops/worker-presence-report'
import type { AgentMail, AgentMailDeps } from './agent-mail-contract'
import { createAgentMailControls } from './agent-mail-controls'
import type {
  ImmediateDeliveryHold,
  MailboxDeliveryHold
} from './delivery-hold/mailbox-delivery-hold'
import { questionAnswerWaitPrefix } from './questions/question-answer-delivery'
import type { RestoredMail } from './restored-mail'
import { isRunningSettledPromptAgent } from './settled-prompt-agent'
import type { StructuredPointerTarget } from './structured-pointer/structured-mailbox-pointer-delivery'
import type { TerminalMailAdmission } from './terminal-mail-admission'
import type { TerminalMailDelivery } from './terminal-mail-delivery'
import type { DeferredReservedTypesByMailbox } from './terminal-pointer/mailbox-pointer-state'

export class AgentMailPart implements AgentMail {
  readonly mailPointerRepointScheduler: AgentMail['mailPointerRepointScheduler']
  readonly orchestrationMailboxOwner: AgentMail['orchestrationMailboxOwner']
  readonly orchestrationMailboxDeliveryTarget: AgentMail['orchestrationMailboxDeliveryTarget']
  readonly orchestrationMailboxPointerDelivery: AgentMail['orchestrationMailboxPointerDelivery']
  readonly orchestrationStructuredMailboxPointerDelivery: AgentMail['orchestrationStructuredMailboxPointerDelivery']
  readonly orchestrationSenderNames: AgentMail['orchestrationSenderNames']
  readonly orchestrationMailboxNotifications: AgentMail['orchestrationMailboxNotifications']
  readonly coordinatorBindRedrive: AgentMail['coordinatorBindRedrive']
  readonly mailHandBack: AgentMail['mailHandBack']
  readonly restoredMailRedrive: AgentMail['restoredMailRedrive']
  readonly mailForeground: AgentMail['mailForeground']
  readonly mailboxTerminals: AgentMail['mailboxTerminals']
  readonly structuredSessionMail: AgentMail['structuredSessionMail']
  readonly deliveryRecheck: AgentMail['deliveryRecheck']
  readonly antigravityMailDismissals: AgentMail['antigravityMailDismissals']
  readonly resolveOrchestrationPointerSubmitTarget: AgentMail['resolveOrchestrationPointerSubmitTarget']

  private readonly admission: TerminalMailAdmission
  private readonly terminalMail: TerminalMailDelivery
  private readonly restored: RestoredMail
  /** Built on first use: only a host with paired servers has one. */
  private peerMailRelay: LazyPeerMailRelay | undefined

  constructor(private readonly deps: AgentMailDeps) {
    const controls = createAgentMailControls(deps, (...mail) => this.notifyMessageArrived(...mail))
    this.mailPointerRepointScheduler = controls.repoints
    this.orchestrationMailboxOwner = controls.recipients.mailboxOwner
    this.orchestrationMailboxDeliveryTarget = controls.recipients.deliveryTarget
    this.orchestrationMailboxPointerDelivery = controls.terminalPointers
    this.orchestrationStructuredMailboxPointerDelivery = controls.chatPointers
    this.orchestrationSenderNames = controls.senderNames
    this.orchestrationMailboxNotifications = controls.notifications
    this.coordinatorBindRedrive = controls.coordinatorBindRedrive
    this.mailHandBack = controls.handBack
    this.restoredMailRedrive = controls.restored.redrive
    this.mailForeground = controls.recipients.foreground
    this.mailboxTerminals = controls.recipients.terminals
    this.structuredSessionMail = controls.chatMail
    this.deliveryRecheck = controls.terminalMail.recheck
    this.antigravityMailDismissals = controls.terminalMail.antigravityDismissals
    this.resolveOrchestrationPointerSubmitTarget = controls.submitTarget
    this.admission = controls.admission
    this.terminalMail = controls.terminalMail
    this.restored = controls.restored
  }

  // Mail that arrived

  notifyMessageArrived(handle: string, messageType?: string, escalationId?: string): void {
    // Heartbeats are stored handled and only record liveness; they never wake a mailbox.
    if (messageType === 'heartbeat') {
      return
    }
    // A bot on another computer answered a group's question: it goes to that room, never a mailbox.
    const roomGroupId = botGroupOfRoomMailAddress(handle)
    if (roomGroupId !== null) {
      this.takeBotGroupRoomMail(roomGroupId)
      return
    }
    if (handle.startsWith('dispatch:')) {
      this.recheckDispatch(handle)
    } else {
      this.mailPointerRepointScheduler.schedule(handle)
    }
    this.orchestrationMailboxNotifications.notifyMessageArrived(handle, messageType, escalationId)
  }

  async wakeItemReminder(handle: string, retryId?: string): Promise<void> {
    if (retryId) {
      // Replaying an inbox row is not a new arrival. An ordinary repoint releases all restored mail.
      const waiters = this.deps.input.messageWaiters
      const consumers = [...(waiters.get(handle) ?? [])].filter(
        (waiter) => !waiter.typeFilter || waiter.typeFilter.includes('status')
      )
      if (consumers.length) {
        waiters.resolveNotified(consumers)
        return
      }
      return this.orchestrationStructuredMailboxPointerDelivery.retryReminder(handle, retryId)
    }
    this.mailPointerRepointScheduler.schedule(handle)
    const accepted = await new Promise<boolean>((resolve) =>
      this.orchestrationMailboxNotifications.notifyMessageArrived(
        handle,
        'status',
        undefined,
        resolve
      )
    )
    if (!accepted) {
      throw new Error('Item reminder wake not accepted')
    }
  }

  notifyCommittedEscalation(handle: string, id: string): void {
    this.orchestrationMailboxNotifications.notifyWorkerReport(handle, 'escalation', id)
  }

  /** A paired computer handed back replies to asks: the asking chats' cards read them again. */
  notifyPeerMailReturned(): void {
    this.deps.window.notifier?.peerMailReturned?.()
    this.deps.events.emitClientEvent({ type: 'peerMailReturned' })
  }

  private recheckDispatch(handle: string): void {
    // A waiting ask rechecks its question, which a settled Dispatch has closed.
    this.deps.input.messageWaiters.notifyPrefix(
      questionAnswerWaitPrefix(handle.slice('dispatch:'.length))
    )
    // A helper that settled may have been all that held back its creator's report.
    reconsiderCreatorRest(handle, this.deps.workers().workerTurnStopReportDeps)
  }

  private takeBotGroupRoomMail(groupId: string): void {
    const { host, orchestration } = this.deps
    BotHosts.takeBotGroupRoomMail(host.service, groupId, () => orchestration.openedDb)
  }

  // Mail for terminals

  deliverPendingMessagesForHandle(handle: string, reservedTypes?: ReadonlySet<string>): void {
    this.terminalMail.deliverForHandle(handle, reservedTypes)
  }

  deliverPendingMessagesForPty(
    ptyId: string,
    reservedByMailbox?: DeferredReservedTypesByMailbox
  ): void {
    this.terminalMail.deliverForPty(ptyId, reservedByMailbox)
  }

  redeliverAfterTurnStop(target: TerminalTurnStopTarget): boolean {
    return this.terminalMail.redeliverAfterTurnStop(target)
  }

  isAgentSettledForDelivery(ptyId: string): boolean {
    return this.admission.isSettled(ptyId)
  }

  refusesTurnStop(ptyId: string, requireCaughtUpScreen = true): boolean {
    return this.admission.refusesTurnStop(ptyId, requireCaughtUpScreen)
  }

  isHookOnlyAntigravity(ptyId: string): boolean {
    return this.admission.isHookOnlyAntigravity(ptyId)
  }

  /** A send may start the probe that then holds its mail; `readTerminalMailHold` knows that hold only after this. */
  async waitForMailHoldVerdict(mailbox: string): Promise<void> {
    const terminal = this.orchestrationMailboxDeliveryTarget.resolveTerminal(mailbox)
    if (terminal) {
      await this.orchestrationMailboxDeliveryTarget.waitForHoldVerdict(terminal.ptyId)
    }
  }

  readTerminalMailHold(mailbox: string): MailboxDeliveryHold | null
  readTerminalMailHold(
    mailbox: string,
    options: { immediate?: boolean; ownershipOnly?: boolean }
  ): ImmediateDeliveryHold | null
  readTerminalMailHold(
    mailbox: string,
    options?: { immediate?: boolean; ownershipOnly?: boolean }
  ): ImmediateDeliveryHold | null {
    return this.admission.readHold(mailbox, options)
  }

  isTerminalRunningSettledPromptAgent(handle: string): Promise<boolean> {
    return isRunningSettledPromptAgent(this.deps, handle)
  }

  // Mail a mailbox's reader takes itself

  hasMessageWaiterFor(mailbox: string, messageType: string): boolean {
    return [...(this.deps.input.messageWaiters.get(mailbox) ?? [])].some(
      (waiter) => !waiter.typeFilter || waiter.typeFilter.includes(messageType)
    )
  }

  /** A check took mail from this mailbox. */
  mailReadFrom(mailbox: string): void {
    this.orchestrationMailboxPointerDelivery.holds.mailRead(mailbox)
  }

  // Mail for chats

  resolveStructuredMailboxTarget(mailboxHandle: string): StructuredPointerTarget | null {
    return this.restored.chatOf(mailboxHandle)
  }

  forgetStructuredSessionMail(sessionId: string): void {
    this.structuredSessionMail.forget(sessionId)
  }

  withdrawStaleChatMail(touched?: Iterable<string>): void {
    this.structuredSessionMail.withdrawStale(touched)
  }

  assertStructuredQueuedMessageAllowed(sessionId: string, messageId: string): void {
    BotHosts.assertBotGroupQueuedMessage(this.deps.host.service, sessionId, messageId)
  }

  // Mail held across a restart, a reload or a sleep

  scheduleRestoredMessageRepoints(): void {
    this.restored.scheduleAll()
  }

  redriveRestoredStructuredMail(onlyChat?: (sessionId: string | undefined) => boolean): void {
    this.restored.redriveChats(onlyChat)
  }

  stopRestoredMailRedrive(): void {
    this.restoredMailRedrive.stop()
  }

  windowGraphReady(wasReady: boolean): void {
    const isReady = this.deps.window.graphStatus === 'ready'
    if (!wasReady && isReady) {
      queueMicrotask(() => this.deps.resume().retrySleptMailboxWakes())
    }
    this.deps.resume().sleptAgentWakes.graphSettled(wasReady, isReady)
  }

  windowReloadCancelled(wasReady: boolean, restored: boolean): void {
    const isReady = this.deps.window.graphStatus === 'ready'
    this.deps.resume().sleptAgentWakes.graphSettled(wasReady, isReady)
    if (restored) {
      // Changes sent while the reload held notifications were dropped; the kept window needs the whole set.
      this.deps.resume().resendSleepingMailWorktrees()
    }
  }

  // Mail from paired servers

  ensureOrchestrationPeerMailRelay(environmentId?: string, options?: { listen: true }): void {
    const { host } = this.deps
    this.peerMailRelay ??= new LazyPeerMailRelay(
      host.service,
      () => host.inputs.orchestrationEnvironmentTransport
    )
    this.peerMailRelay.ensure(environmentId, options)
  }

  /** What the pull loop last heard from a paired server, without asking it. */
  getPeerServerAnswerStatus(environmentId: string): PeerServerAnswerStatus | undefined {
    return this.peerMailRelay?.answerStatus(environmentId)
  }

  stopOrchestrationPeerMailRelay(): void {
    this.peerMailRelay?.stop()
  }
}

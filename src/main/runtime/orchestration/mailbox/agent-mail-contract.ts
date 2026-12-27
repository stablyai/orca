import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { RuntimeBots } from '../../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { Late } from '../../parts/late'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { HeadlessScreens } from '../../terminal/output/headless-screens-contract'
import type { PtyOutputIngestion } from '../../terminal/output/pty-output-ingestion-contract'
import type { TerminalOutput } from '../../terminal/output/terminal-output-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { TerminalTurnStopTarget } from '../../terminal/stop/terminal-turn-stops'
import type { AntigravityMailAnnouncementDismissals } from '../../terminal/wait/antigravity-mail-announcement-dismiss'
import type { TerminalDeliveryRecheck } from '../../terminal/wait/terminal-delivery-recheck'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { RuntimeOrchestration } from '../runtime-orchestration-contract'
import type { AgentWorkers } from '../workers/agent-workers-contract'
import type { HelperMailHandBack } from './notifications/helper-mail-hand-back'
import type { MailPointerRepointScheduler } from './notifications/mail-pointer-repoint-scheduler'
import type { OrchestrationMailboxNotificationCoordinator } from './notifications/mailbox-notification-coordinator'
import type { RestoredMailRedrive } from './notifications/restored-mail-redrive'
import type { RunCoordinatorBindRedrive } from './notifications/run-coordinator-bind-redrive'
import type { MailForeground } from './routing/mail-foreground'
import type { OrchestrationMailboxDeliveryTarget } from './routing/mailbox-delivery-target'
import type { OrchestrationMailboxOwner } from './routing/mailbox-owner'
import type { OrchestrationMailboxTerminals } from './routing/mailbox-terminal-identity'
import type { StructuredSessionMail } from './routing/structured-session-mail'
import type { RuntimeMessageWaiter } from './runtime-message-waiters'
import type { RuntimeOrchestrationSenderNames } from './senders/runtime-orchestration-sender-names'
import type {
  OrchestrationStructuredMailboxPointerDelivery,
  StructuredPointerTarget
} from './structured-pointer/structured-mailbox-pointer-delivery'
import type { OrchestrationMailboxPointerDelivery } from './terminal-pointer/mailbox-pointer-delivery'
import type { DeferredReservedTypesByMailbox } from './terminal-pointer/mailbox-pointer-state'
import type { OrchestrationMailboxPointerSubmitTarget } from './terminal-pointer/mailbox-pointer-submit'

/** Delivers orchestration mail into terminals and chats. */
export type AgentMail = {
  readonly mailPointerRepointScheduler: MailPointerRepointScheduler
  readonly orchestrationMailboxOwner: OrchestrationMailboxOwner
  readonly orchestrationMailboxDeliveryTarget: OrchestrationMailboxDeliveryTarget
  readonly orchestrationMailboxPointerDelivery: OrchestrationMailboxPointerDelivery<RuntimeMessageWaiter>
  readonly orchestrationStructuredMailboxPointerDelivery: OrchestrationStructuredMailboxPointerDelivery<RuntimeMessageWaiter>
  readonly orchestrationSenderNames: RuntimeOrchestrationSenderNames
  readonly orchestrationMailboxNotifications: OrchestrationMailboxNotificationCoordinator<RuntimeMessageWaiter>
  readonly coordinatorBindRedrive: RunCoordinatorBindRedrive
  readonly mailHandBack: HelperMailHandBack
  /** Offers restored mail a few mailboxes at a time; stops on DB close or host shutdown. */
  readonly restoredMailRedrive: RestoredMailRedrive
  readonly mailForeground: MailForeground
  readonly mailboxTerminals: OrchestrationMailboxTerminals
  readonly structuredSessionMail: StructuredSessionMail
  readonly deliveryRecheck: TerminalDeliveryRecheck
  readonly antigravityMailDismissals: AntigravityMailAnnouncementDismissals

  redriveRestoredStructuredMail(onlyChat?: (sessionId: string | undefined) => boolean): void
  notifyMessageArrived(handle: string, messageType?: string, escalationId?: string): void
  /** An agent's question or note for its owner came, went or reopened: Activity reads them again. */
  notifyOwnerMessagesChanged(): void
  /** The terminal a staged pointer's Enter goes to, re-read so a replaced process gets none. */
  resolveOrchestrationPointerSubmitTarget(
    ptyId: string
  ): OrchestrationMailboxPointerSubmitTarget | null
  /** Mail that waited on a restoring window can wake its slept pane once the window is ready. */
  windowGraphReady(wasReady: boolean): void
  windowReloadCancelled(wasReady: boolean, restored: boolean): void
  resolveStructuredMailboxTarget(mailboxHandle: string): StructuredPointerTarget | null
  scheduleRestoredMessageRepoints(): void
  deliverPendingMessagesForPty(
    ptyId: string,
    reservedByMailbox?: DeferredReservedTypesByMailbox
  ): void
  isAgentSettledForDelivery(ptyId: string): boolean
  refusesTurnStop(ptyId: string, requireCaughtUpScreen?: boolean): boolean
  isHookOnlyAntigravity(ptyId: string): boolean
  redeliverAfterTurnStop(target: TerminalTurnStopTarget): boolean
  assertStructuredQueuedMessageAllowed(sessionId: string, messageId: string): void
  /** `listen` looks at every paired server again, for asks an agent here can now take. */
  ensureOrchestrationPeerMailRelay(
    environmentId?: string,
    options?: {
      listen: true
    }
  ): void
  stopOrchestrationPeerMailRelay(): void
}

export type AgentMailDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  events: RuntimeEvents
  ptyHost: PtyHost
  sessions: SavedSessions
  output: TerminalOutput
  screens: HeadlessScreens
  agents: PaneAgents
  input: TerminalInput
  bots: RuntimeBots

  resume: Late<
    AgentResume,
    | 'owesAnySleepingMail'
    | 'publishSleepingMail'
    | 'requestSleptMailboxWake'
    | 'resendSleepingMailWorktrees'
    | 'retrySleptMailboxWakes'
    | 'sleptAgentWakes'
  >
  workers: Late<
    AgentWorkers,
    | 'chatWorkerModelWait'
    | 'failActiveDispatchOnExit'
    | 'unconfirmedWorkerStarts'
    | 'workerTurnStopReportDeps'
  >
  ingestion: Late<PtyOutputIngestion, 'applyTrackedPtyTitle'>
}

/** What the runtime service offers its callers from here. */
export const AGENT_MAIL_API = [
  'deliverPendingMessagesForHandle',
  'ensureOrchestrationPeerMailRelay',
  'forgetStructuredSessionMail',
  'getPeerServerAnswerStatus',
  'hasMessageWaiterFor',
  'isTerminalRunningSettledPromptAgent',
  'mailReadFrom',
  'notifyCommittedEscalation',
  'notifyMessageArrived',
  'notifyPeerMailReturned',
  'orchestrationSenderNames',
  'readTerminalMailHold',
  'redriveRestoredStructuredMail',
  'stopRestoredMailRedrive',
  'structuredSessionMail',
  'waitForMailHoldVerdict',
  'withdrawStaleChatMail'
] as const

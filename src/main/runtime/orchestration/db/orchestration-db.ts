import { isSqliteCorruption } from '../../../sqlite/sqlite-read-failure'
import { isUnusableDatabaseError } from '../../../sqlite/versioned-cache-database'
import { notifyCrewAfter } from '../crew/crew-mutation-notifications'
import type { CrewMutation } from '../crew/crew-mutation-scopes'
import { hardenOrchestrationDatabaseFiles } from './database-file-permissions'
import { setAsideUnusableOrchestrationDb } from './orchestration-db-file'
import { backfillFederatedStubHomeRuns } from './federation/federated-stub-home-run-backfill'
import { migratePairedServerAccessFromAllowances } from './federation/paired-server-access-migration'
import {
  installRemovedWorkCapture,
  isRemovedWorkCaptureIntact
} from './reset/removed-orchestration-work-store'
import {
  createCoordinatorMailRoutingTrigger,
  createRunCoordinatorAddressTriggers,
  rememberCurrentRunCoordinatorHandles,
  RunCoordinatorMailStore
} from './runs/run-coordinator-mail-routing'
import { createTables } from './schema/create-tables'
import { createPeerRunQueueTriggers } from './peer-runs/peer-run-queue-sql'
import { migrate } from './schema/migrate'
import { backfillStructuredWorkerOrcaSessionIds } from './schema/structured-worker-orca-session-backfill'
import { reconcileSettledWorkerDispatches } from './worker-dispatch/worker-dispatch-settlement'
import { installWorkerTerminalPriorOwnerIndex } from './worker-terminal/worker-terminal-prior-owner-index'
import { installWorkerTerminalReleaseAttempts } from './worker-terminal/worker-terminal-release-attempt'
import { refreshOutstandingDeliveryTrigger } from './schema/migrate-v41'
import {
  ensurePostMigrationColumns,
  ensureRuntimeIndexesAndTriggers
} from './schema/ensure-runtime-schema-indexes'
import { installWorkerDockSchema } from './schema/worker-dock-schema'
import { installOrchestrationCacheRevisions } from './cache-revisions/orchestration-cache-revisions'
import { installUnreadWorkerReportDispatchesSchema } from './messages/unread-worker-report-dispatches-schema'
import { installOpenBotRequestsSchema } from './bot-requests/bot-request-open-index'
import { BotGroupDb } from './bot-groups/bot-group-store-db'
import { BotConversationActsForStore } from './bot-requests/bot-conversation-acts-for-store'
import { WorkerQuotaPoolStore } from './worker-recovery/worker-quota-pool-store'
import { WorkerCheckpointStore } from './worker-recovery/worker-checkpoint-store'
import { WorkerRecoveryClaimsStore } from './worker-recovery/worker-recovery-claims-store'
import { BotRequestOutcomeStore } from './bot-requests/bot-request-outcomes'
import { BotRequestStore } from './bot-requests/bot-request-store'
import { BotRunResendStore } from './bot-requests/bot-run-resend-store'
import { PeerMailStore } from './federation/peer-mail-store'
import { MailWakeAttemptStore } from './messages/mail-wake-attempt-store'
import { StructuredMailSendStore } from './messages/structured-mail-send-store'
import { MutationReceiptStore } from './mutation-receipts/mutation-receipt-store'
import { PeerRunStore } from './peer-runs/peer-run-store'
import { WorkerDockSourcePresence } from './worker-dock-source-presence'
import { registerOrchestrationDbClass } from './orchestration-db-class'
import { OrchestrationConnection } from './orchestration-connection'
import { RunStore } from './runs/run-store'
import { RunBindingStore } from './runs/run-binding'
import { RunDeliveryStore } from './runs/run-delivery'
import { LegacyCoordinatorMailStore } from './runs/legacy-coordinator-mail-takeover'
import { CoordinatorRunStore } from './coordinator-runs/coordinator-run-store'
import { MessageStore } from './messages/message-insert'
import { MessageInboxStore } from './messages/message-inbox'
import { MailboxDeliveryStore } from './messages/role-mailbox-delivery'
import { MailboxPointerStore } from './messages/mailbox-pointer-enter-state'
import { DirectMailStore } from './messages/direct-mailbox-routing'
import { ForeignDirectMailStore } from './messages/foreign-direct-mailbox-routing'
import { QuestionStore } from './questions/question-threads'
import { DecisionGateStore } from './decision-gates/decision-gate-store'
import { TaskStore } from './tasks/task-store'
import { TaskStatusStore } from './tasks/task-status-transition'
import { LifecycleStore } from './lifecycle-transition'
import { AttemptObservationStore } from './attempt-observation-store'
import { DispatchStore } from './dispatch-context/dispatch-context-store'
import { DispatchLookupStore } from './dispatch-context/dispatch-lookup'
import { DispatchLinkStore } from './dispatch-context/dispatch-links-by-id'
import { DispatchBriefStore } from './dispatch-context/dispatch-brief'
import { DispatchCompletionStore } from './dispatch-context/dispatch-completion'
import { WorkerProgressStore } from './dispatch-context/dispatch-progress'
import { WorkerReportStore } from './dispatch-context/worker-report-settlement'
import { DispatchDepthStore } from './dispatch-depth'
import { WorkerStartStore } from './worker-dispatch/worker-dispatch-start'
import { WorkerStageStore } from './worker-dispatch/worker-dispatch-stage'
import { WorkerAuthorityStore } from './worker-dispatch/worker-dispatch-authority'
import { WorkerDispatchStore } from './worker-dispatch/worker-dispatch-outcome'
import { WorkerStopStore } from './worker-dispatch/worker-dispatch-stop'
import { WorkerAbandonmentStore } from './worker-dispatch/worker-dispatch-abandon'
import { WorkerTerminalRecoveryStore } from './worker-dispatch/worker-terminal-recovery'
import { WorkerTerminalStore } from './worker-terminal/worker-terminal-resource-store'
import { WorkerTerminalListingStore } from './worker-terminal/worker-terminal-listing'
import { WorkerTerminalTransferStore } from './worker-terminal/worker-terminal-transfer'
import { WorkerTerminalReleaseStore } from './worker-terminal/worker-terminal-release'
import { WorkerTerminalArchiveStore } from './worker-terminal/worker-terminal-archive'
import { WorkerTerminalAutoReleaseStore } from './worker-terminal/worker-terminal-auto-release'
import { SessionPartyStore } from './worker-terminal/session-party-rows'
import { LegacyPrincipalStore } from './legacy/legacy-compatibility-principals'
import { LegacyCandidateStore } from './legacy/legacy-compatibility-candidates'
import { LegacyRecoveryStore } from './legacy/legacy-recovery-cohort'
import { LegacyAskStore } from './legacy/legacy-ask-operation'
import { LegacyReplyStore } from './legacy/legacy-reply-operation'
import { LegacyLifecycleStore } from './legacy/legacy-lifecycle-operation'
import { LegacyMailStore } from './legacy/legacy-mail-acknowledge'
import { LegacyQuestionStore } from './legacy/legacy-question-lookup'
import { LegacyQuestionAnswerStore } from './legacy/legacy-question-acknowledge'
import { LegacyWorkerCompletionStore } from './legacy/legacy-worker-completion'
import { RemoteAttachmentStore } from '../legacy-remote/remote-dispatch-attachment-create'
import { RemoteAttachmentAuthorityStore } from '../legacy-remote/remote-dispatch-attachment-authority'
import { RemoteAttachmentReleaseStore } from '../legacy-remote/remote-dispatch-attachment-release'
import { RemoteAttachmentStopStore } from '../legacy-remote/remote-dispatch-attachment-stop'
import { RemoteQuestionStore } from '../legacy-remote/remote-question-store'
import { FederatedDispatchStore } from '../legacy-remote-home/federated-dispatch-store'
import { FederatedWorkerStartStore } from '../legacy-remote-home/federated-worker-start-reconcile'
import { FederatedAutoReleaseStore } from '../legacy-remote-home/federated-home-auto-release-store'
import { FederatedObservationFenceStore } from '../legacy-remote/federated-dispatch-observation-fence'
import { FederationRelayQueueStore } from '../legacy-remote/federation-relay-enqueue'
import { FederationRelayItemStore } from '../legacy-remote/federation-relay-item'
import { FederationRelayReportStore } from '../legacy-remote/federation-relay-report-acknowledgment'
import { FederationRelayAckStore } from './federation/federation-relay-ack'
import { FederationRelayImportStore } from '../legacy-remote-home/federation-relay-import'
import { OrchestrationResetStore } from './reset/orchestration-reset'

export class OrchestrationDb extends OrchestrationConnection {
  readonly runs = new RunStore(this)
  readonly runBindings = new RunBindingStore(this)
  readonly runDeliveries = new RunDeliveryStore(this)
  readonly runCoordinatorMail = new RunCoordinatorMailStore(this)
  readonly legacyCoordinatorMail = new LegacyCoordinatorMailStore(this)
  readonly coordinatorRuns = new CoordinatorRunStore(this)
  readonly messages = new MessageStore(this)
  readonly inbox = new MessageInboxStore(this)
  readonly mailboxDeliveries = new MailboxDeliveryStore(this)
  readonly mailboxPointers = new MailboxPointerStore(this)
  readonly directMail = new DirectMailStore(this)
  readonly foreignDirectMail = new ForeignDirectMailStore(this)
  readonly questions = new QuestionStore(this)
  readonly decisionGates = new DecisionGateStore(this)
  readonly tasks = new TaskStore(this)
  readonly taskStatus = new TaskStatusStore(this)
  readonly lifecycle = new LifecycleStore(this)
  readonly attemptObservations = new AttemptObservationStore(this)
  readonly dispatches = new DispatchStore(this)
  readonly dispatchLookup = new DispatchLookupStore(this)
  readonly dispatchLinks = new DispatchLinkStore(this)
  readonly dispatchBriefs = new DispatchBriefStore(this)
  readonly dispatchCompletion = new DispatchCompletionStore(this)
  readonly workerProgress = new WorkerProgressStore(this)
  readonly workerReports = new WorkerReportStore(this)
  readonly dispatchDepth = new DispatchDepthStore(this)
  readonly workerStarts = new WorkerStartStore(this)
  readonly workerStages = new WorkerStageStore(this)
  readonly workerAuthority = new WorkerAuthorityStore(this)
  readonly workerDispatches = new WorkerDispatchStore(this)
  readonly workerStops = new WorkerStopStore(this)
  readonly workerAbandonment = new WorkerAbandonmentStore(this)
  readonly terminalRecovery = new WorkerTerminalRecoveryStore(this)
  readonly workerTerminals = new WorkerTerminalStore(this)
  readonly terminalListing = new WorkerTerminalListingStore(this)
  readonly terminalTransfers = new WorkerTerminalTransferStore(this)
  readonly terminalReleases = new WorkerTerminalReleaseStore(this)
  readonly terminalArchives = new WorkerTerminalArchiveStore(this)
  readonly terminalAutoRelease = new WorkerTerminalAutoReleaseStore(this)
  readonly sessionParties = new SessionPartyStore(this)
  readonly legacyPrincipals = new LegacyPrincipalStore(this)
  readonly legacyCandidates = new LegacyCandidateStore(this)
  readonly legacyRecovery = new LegacyRecoveryStore(this)
  readonly legacyAsks = new LegacyAskStore(this)
  readonly legacyReplies = new LegacyReplyStore(this)
  readonly legacyLifecycle = new LegacyLifecycleStore(this)
  readonly legacyMail = new LegacyMailStore(this)
  readonly legacyQuestions = new LegacyQuestionStore(this)
  readonly legacyQuestionAnswers = new LegacyQuestionAnswerStore(this)
  readonly legacyWorkerCompletions = new LegacyWorkerCompletionStore(this)
  readonly remoteAttachments = new RemoteAttachmentStore(this)
  readonly remoteAuthority = new RemoteAttachmentAuthorityStore(this)
  readonly remoteReleases = new RemoteAttachmentReleaseStore(this)
  readonly remoteStops = new RemoteAttachmentStopStore(this)
  readonly remoteQuestions = new RemoteQuestionStore(this)
  readonly federatedDispatches = new FederatedDispatchStore(this)
  readonly federatedWorkerStarts = new FederatedWorkerStartStore(this)
  readonly federatedAutoReleases = new FederatedAutoReleaseStore(this)
  readonly observationFences = new FederatedObservationFenceStore(this)
  readonly relayQueue = new FederationRelayQueueStore(this)
  readonly relayItems = new FederationRelayItemStore(this)
  readonly relayReports = new FederationRelayReportStore(this)
  readonly relayAcks = new FederationRelayAckStore(this)
  readonly relayImports = new FederationRelayImportStore(this)
  readonly resets = new OrchestrationResetStore(this)
  readonly botGroups: BotGroupDb
  readonly botRequests: BotRequestStore
  readonly botRequestOutcomes: BotRequestOutcomeStore
  readonly botConversationActsFor: BotConversationActsForStore
  readonly workerQuotaPools: WorkerQuotaPoolStore
  readonly workerCheckpoints: WorkerCheckpointStore
  readonly workerRecoveries: WorkerRecoveryClaimsStore
  readonly botRunResends: BotRunResendStore
  readonly mailWakeAttempts: MailWakeAttemptStore
  readonly structuredMailSends: StructuredMailSendStore
  readonly peerMail: PeerMailStore
  readonly peerRuns: PeerRunStore
  readonly mutationReceipts: MutationReceiptStore

  constructor(dbPath: (string & {}) | ':memory:') {
    super()
    try {
      this.open(dbPath)
    } catch (error) {
      if (dbPath === ':memory:' || !(isSqliteCorruption(error) || isUnusableDatabaseError(error))) {
        this.db?.close()
        throw error
      }
      // Every later access would throw too and quit the app at each launch; keep the bytes for recovery.
      const aside = setAsideUnusableOrchestrationDb(dbPath, () => this.db?.close())
      console.warn(
        `[orchestration] unreadable database moved to ${aside}; starting a new one`,
        error
      )
      const failed = this.db
      try {
        this.open(dbPath)
      } catch (retryError) {
        // The replacement may have opened before init failed; the caller never receives it to close.
        if (this.db !== failed) {
          this.db?.close()
        }
        throw retryError
      }
    }
    // After the open, which may have replaced the connection.
    const { db } = this
    this.botGroups = new BotGroupDb(db)
    this.botRequests = new BotRequestStore(db, this)
    this.botRequestOutcomes = new BotRequestOutcomeStore(db, this)
    this.botConversationActsFor = new BotConversationActsForStore(db)
    this.workerQuotaPools = new WorkerQuotaPoolStore(db)
    this.workerCheckpoints = new WorkerCheckpointStore(db)
    this.workerRecoveries = new WorkerRecoveryClaimsStore(db)
    this.botRunResends = new BotRunResendStore(db)
    this.mailWakeAttempts = new MailWakeAttemptStore(db)
    this.structuredMailSends = new StructuredMailSendStore(db, this)
    this.peerMail = new PeerMailStore(db, this)
    this.peerRuns = new PeerRunStore(db, this)
    this.mutationReceipts = new MutationReceiptStore(
      db,
      () => this.receiptWriteListener?.(),
      () => this.crewChanges.notify()
    )
  }

  private open(dbPath: string): void {
    this.connect(dbPath)
    createTables(this.db)
    // Read before migrate, which drops the capture triggers it may need to rebuild around.
    const removedWorkCaptureWasIntact = isRemovedWorkCaptureIntact(this.db)
    migrate(this)
    migratePairedServerAccessFromAllowances(this.db)
    installWorkerDockSchema(this.db)
    this.workerDockSources = new WorkerDockSourcePresence(this.db)
    refreshOutstandingDeliveryTrigger(this.db)
    installWorkerTerminalPriorOwnerIndex(this)
    installWorkerTerminalReleaseAttempts(this)
    ensurePostMigrationColumns(this.db)
    createRunCoordinatorAddressTriggers(this.db)
    createPeerRunQueueTriggers(this.db)
    backfillFederatedStubHomeRuns(this.db)
    // After every open step that creates Runs, before any step that deletes work.
    installRemovedWorkCapture(this.db, removedWorkCaptureWasIntact)
    backfillStructuredWorkerOrcaSessionIds(this.db)
    ensureRuntimeIndexesAndTriggers(this.db)
    installUnreadWorkerReportDispatchesSchema(this.db)
    installOpenBotRequestsSchema(this.db)
    reconcileSettledWorkerDispatches(this.db)
    new WorkerRecoveryClaimsStore(this.db).reconcileStaleClaimsWithExistingSuccessor()
    createCoordinatorMailRoutingTrigger(this.db)
    rememberCurrentRunCoordinatorHandles(this.db)
    installOrchestrationCacheRevisions(this.db)
    this.installNotices()
    hardenOrchestrationDatabaseFiles(dbPath)
    this.watchIdleness()
  }

  /** Here, not in the stores' base: reader threads load store files and must not load crew schemas. */
  notifyCrewAfter<T>(name: CrewMutation, input: unknown, mutate: () => T): T {
    return notifyCrewAfter(this, name, input, mutate)
  }

  protected creatorSessionOf(dispatchId: string): string | null | undefined {
    return this.dispatches.getDispatchContextById(dispatchId)?.creator_orca_session_id
  }
}

/** Only the connection: what read queries need, so a reader thread's read-only one runs them too. */
export type OrchestrationDbConnection = Pick<OrchestrationDb, 'db'>

registerOrchestrationDbClass(OrchestrationDb)

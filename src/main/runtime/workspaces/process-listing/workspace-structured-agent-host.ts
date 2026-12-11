import type { StructuredAgentSessionHostRequest } from '../../agent-session/installation/structured-agent-session-runtime'
import { backfillInstalledBotBackgroundChats } from '../../../bots/bot-background-chat-backfill'
import {
  closeFinishedBotChatsOnStart,
  createDailyQuietBotChatSweep,
  QUIET_BOT_CHAT_SWEEP_INTERVAL_MS
} from '../../../bots/bot-finished-chat-sweeps'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RuntimeChatWorkerEvents } from '../../orchestration/workers/turn-stops/chat-worker-runtime-events'
import { openAgentSessionRecordStoreOnce } from '../../agent-session/records/agent-session-record-store-slot'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import { WorkerAutoReleaseActivity } from '../../orchestration/terminal-authority/release/worker-auto-release-activity'

export abstract class OrcaRuntimeWithStructuredAgentSessionHost extends RuntimeChatWorkerEvents {
  protected readonly workerAutoReleaseActivity = new WorkerAutoReleaseActivity(
    () => this._orchestrationDb
  )

  /** Admission needs only the ledger; a later chat host must reuse this store. */
  async openAgentSessionRecordStore(): Promise<AgentSessionRecordStore> {
    return (await openAgentSessionRecordStoreOnce(this.recordStoreLocation())).store
  }

  /** CI-line watches run on every host once it serves (`admit`), whether or not a chat was ever opened. */
  startPullRequestWatches(options: { admit?: boolean } = {}): void {
    void import('../../agent-session/installation/runtime-structured-agent-session-bootstrap').then(
      ({ startRuntimePullRequestWatches }) =>
        startRuntimePullRequestWatches(
          {
            legacySessionTabIds: this.legacyStructuredSessionTabIds,
            teammateHomeBots: this.teammateHomeBots,
            resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
            store: () => this.requireStore()
          },
          options
        )
    )
  }

  /** Defer host creation until profile paths are final and chat is used; reuse an admission-opened record store. */
  async ensureStructuredAgentSessionHost(
    request?: StructuredAgentSessionHostRequest
  ): Promise<void> {
    const { ensureRuntimeStructuredAgentSessionHost } =
      await import('../../agent-session/installation/runtime-structured-agent-session-bootstrap')
    await ensureRuntimeStructuredAgentSessionHost(
      {
        legacySessionTabIds: this.legacyStructuredSessionTabIds,
        teammateHomeBots: this.teammateHomeBots,
        claimKeyId: this.agentSessionClaimSigner.keyId,
        requireStore: () => this.requireStore(),
        resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
        getCommitMessageAgentEnvironmentResolvers: () =>
          this.getCommitMessageAgentEnvironmentResolvers(),
        getOrchestrationDbIfAvailable: () => this.getOrchestrationDbIfAvailable?.() ?? null,
        getExistingOrchestrationDb: () => this.getExistingOrchestrationDb(),
        getOrchestrationDb: () => this.getOrchestrationDb(),
        readWorkerDockSource: (source) => this._orchestrationDb?.workerDockSources.read(source),
        refreshStructuredConversationTabTitle: (workspaceId, sessionId) =>
          this.refreshStructuredConversationTabTitle(workspaceId, sessionId),
        structuredAgentCatalogDependencies: () => this.structuredAgentCatalogDependencies(),
        botStructuredSessionHostDeps: (requireStore) =>
          this.botStructuredSessionHostDeps(requireStore),
        usageLimitAutoContinueHostDeps: () => this.usageLimitAutoContinueHostDeps(),
        resolveStructuredAgentLaunchAccountHome: (record, purpose) =>
          this.resolveStructuredAgentLaunchAccountHome(record, purpose),
        // Codex's launch prepares its selected account again, so here it's only read: prepared once.
        resolveStructuredAgentSwitchAccountHome: (agent, record, permissionMode) =>
          this.resolveStructuredAgentAccountHome(agent, agent === 'codex' ? 'read' : 'launch', {
            worktree: `id:${record.location.workspaceId}`,
            location: record.location,
            launchDirectory: record.launchDirectory,
            ...(permissionMode ? { permissionMode } : {})
          }),
        prepareStructuredAgentLaunchAccountHome: (record, launchDirectory) =>
          this.prepareStructuredAgentLaunchAccountHome(record, launchDirectory),
        codexSystemDefaultHomeSelected: () => this.codexSystemDefaultHomeSelected(),
        onStructuredRequestFailureForErrorMail: (failure) =>
          this.onStructuredRequestFailureForErrorMail(failure),
        onStructuredIdleProviderDeathForMail: (death) =>
          this.onStructuredIdleProviderDeathForMail(death),
        onStructuredUserClosedProviderForMail: (closed) =>
          this.onStructuredUserClosedProviderForMail(closed),
        notifyCrewChanges: (change) => this.crewChanges.notify(change),
        onStructuredSessionStatusForMail: (summary) =>
          this.onStructuredSessionStatusForMail(summary),
        observeWorkerAutoReleaseChat: (summary) =>
          this.workerAutoReleaseActivity.observeChat(summary),
        firstWorkRenameRuntime: this,
        structuredAgentStatusSinkFn: this.structuredAgentStatusSinkFn,
        onStructuredSessionTabHidden: (sessionId) => this.onStructuredSessionTabHidden(sessionId),
        structuredChatMailOwed: (sessionId, from) => this.structuredChatMailOwed(sessionId, from),
        assertStructuredChatAcquireAdmissible: (record) =>
          this.assertStructuredChatAcquireAdmissible(record),
        botAttentionDeliveryDeps: () => this.botAttentionDeliveryDeps(),
        readOrchestrationForPaneKey: (paneKey) =>
          this.agentOrchestrationProjection.getForPaneKey(paneKey),
        dispatchMobileNotification: (event) => this.mobileNotifications.dispatch(event),
        reconcileStructuredPromptAttention: (state) =>
          this.mobileNotifications.reconcileStructuredPromptAttention(state),
        workerTurnStopReportDeps: this.workerTurnStopReportDeps,
        // Gives installed bots' older background chats their rows once the chat host is up.
        backfillBotBackgroundChats: () =>
          backfillInstalledBotBackgroundChats(() => this.wiredBots()),
        closeFinishedBotChatsOnStart: () => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OrcaRuntimeService is the concrete subclass of OrcaRuntimeWithGetWorktreePs.
          void closeFinishedBotChatsOnStart(this as unknown as OrcaRuntimeService).catch(
            (error: unknown) =>
              console.warn('[bots] could not close finished task chats at host start', error)
          )
        },
        onIdleSweepTick: (() => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OrcaRuntimeService is the concrete subclass of OrcaRuntimeWithGetWorktreePs.
          const sweep = createDailyQuietBotChatSweep(
            this as unknown as OrcaRuntimeService,
            QUIET_BOT_CHAT_SWEEP_INTERVAL_MS,
            Date.now()
          )
          return async (now: number) => {
            await sweep(now)
          }
        })(),
        redriveRestoredStructuredMail: () => this.redriveRestoredStructuredMail()
      },
      request
    )
    // Starts watches not yet running once the host has served: a failed first start or a teardown retries here.
    this.startPullRequestWatches()
  }
}

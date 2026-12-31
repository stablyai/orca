import {
  openCodeProfileStatus,
  replacementOpenCodeHome
} from '../../../opencode/accounts/opencode-account-removal'
import type { RuntimeBots } from '../runtime-bots-contract'
import type { agentModelCatalogDeps } from '../../session-tabs/chat/agent-model-catalog-deps'
import type { botChatHostDeps } from '../../session-tabs/chat/bot-chat-host-deps'
import { bindWorkerRuntime } from '../../orchestration/workers/launch/worker-runtime'
import { crewChatStatusChange } from '../../orchestration/crew/crew-changes'
import { resolveHostStructuredAgentLaunchEnvironment } from '../launch/structured-agent-launch-support'
import {
  ensureStructuredAgentSessionHost as installStructuredAgentSessionHost,
  type StructuredAgentSessionHostRequest
} from './structured-agent-session-runtime'
import {
  createStructuredAttentionMobileDelivery,
  readStructuredAttentionWorkspaceLabels
} from '../lifecycle/structured-agent-session-mobile-attention'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { botOwnerOf, indexWorkspaceBots } from '../../../bots/workspaces/bot-workspace-place'
import { maybeAutoRenameWorkspaceOnFirstStructuredTurn } from '../../../agent-hooks/first-work/first-work-structured-session-rename'
import { firstWorkRenameDeps } from '../../../agent-hooks/first-work/first-work-rename-runtime'
import { createStructuredChatNamingHandler } from '../../../native-chat/structured-chat-naming'
import { structuredChatNamingDeps } from '../naming/structured-chat-naming-runtime'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { chatWorkerTurnStopReporter } from '../../orchestration/workers/turn-stops/chat-worker-turn-stops'
import {
  isStructuredWorkerChat,
  structuredChatHasActiveDispatch,
  structuredWorkerOpenTaskTitle,
  structuredWorkerOwesWork
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import { resolveStructuredWorkerIdentityForRoot } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { structuredAgentSettingGates } from '../launch/structured-agent-setting-gates'
import { structuredChatWorkspaceTrustDecision } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import { keepOpenClaudeConversations } from '../../../claude/transcripts/claude-open-chat-retention'
import { nativeChatIdleStopMs } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import type { prWatchWorkspaceSources } from '../lifecycle/pr-watch-workspace-sources'
import { workerDockFailureSink } from '../../orchestration/dock/worker-dock-provider-failures'
import { botStructuredSessionWiring } from '../../../bots/chats/bot-structured-session-wiring'
import { workerDockSourceOfSession } from '../../orchestration/dock/worker-dock-source'
import { endBotLaunchKeyGrants } from '../../../api-keys/api-key-bot-launch'
import type { WorkerAutoReleaseActivity } from '../../orchestration/terminal-authority/release/worker-auto-release-activity'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isPhoneFinishSnoozed } from '../../push/notifications/thread-notification-snoozes'
import { hostAntigravityChatCanSwitchAccount } from '../../../antigravity/chat/antigravity-chat-can-switch-account'
import { acpAutoVersionFallbackAllowed } from '../../../agent-acp/acp-launch-registry'
import type { StructuredAgentSessionStatusSink } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-status-ownership'
import { wslMovedChatFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import { workspaceRecordGone } from '../../workspaces/catalog/workspace-record-gone'
import { reportKeptWorkerExit } from '../../orchestration/workers/turn-stops/restart-worker-stop-report'
import type { StructuredAgentSessionLaunchContinuation } from '../lifecycle/structured-agent-session-launch-continuation'

type StructuredHostDeps = Exclude<
  Parameters<typeof installStructuredAgentSessionHost>[0],
  () => unknown
>
type StructuredAttentionDeps = Parameters<typeof createStructuredAttentionMobileDelivery>[0]
type TurnStopReporterDeps = Parameters<typeof chatWorkerTurnStopReporter>[0]
type FirstWorkRenameStore = Parameters<typeof firstWorkRenameDeps>[0]
type FirstWorkRenameRuntime = Parameters<typeof firstWorkRenameDeps>[1]
type NamingStore = ReturnType<Parameters<typeof structuredChatNamingDeps>[0]>
type NamingRuntime = Parameters<typeof structuredChatNamingDeps>[1]
type PrWatchSourcesRuntime = Parameters<typeof prWatchWorkspaceSources>[0]

export type RuntimeStructuredAgentSessionHostBootstrapContext = {
  legacySessionTabIds: StructuredHostDeps['legacySessionTabIds']
  teammateHomeBots: StructuredHostDeps['teammateHomeBots']
  claimKeyId: StructuredHostDeps['claimKeyId']
  requireStore: () => RuntimeStore & FirstWorkRenameStore & NamingStore
  resolveRuntimeFileTarget: PrWatchSourcesRuntime['resolveRuntimeFileTarget']
  getCommitMessageAgentEnvironmentResolvers: NamingRuntime['getAgentEnvResolvers']
  openedDb: () => OrchestrationDb | null
  getExistingOrchestrationDb: () => OrchestrationDb | null
  withOrchestrationDb: (write: (db: OrchestrationDb) => void) => void
  readWorkerDockSource: (
    source: string
  ) => ReturnType<NonNullable<StructuredHostDeps['readWorkerDockPresence']>>
  refreshStructuredConversationTabTitle: NonNullable<NamingRuntime['retitleOpenTab']>
  structuredAgentCatalogDependencies: () => ReturnType<typeof agentModelCatalogDeps>
  botStructuredSessionHostDeps: (
    requireStore: () => RuntimeStore,
    wire: typeof botStructuredSessionWiring
  ) => ReturnType<typeof botChatHostDeps>
  usageLimitAutoContinueHostDeps: () => StructuredHostDeps['usageLimitAutoContinue']
  resolveStructuredAgentLaunchAccountHome: NonNullable<StructuredHostDeps['launchAccountHome']>
  resolveStructuredAgentSwitchAccountHome: NonNullable<
    StructuredHostDeps['resolveSwitchAccountHome']
  >
  awaitHostAccount: NonNullable<StructuredHostDeps['awaitHostAccount']>
  prepareLaunchAccountHome: NonNullable<StructuredHostDeps['prepareLaunchAccountHome']>
  prepareSelectedCodexHomeForChat: NonNullable<
    StructuredHostDeps['prepareSelectedCodexHomeForChat']
  >
  codexSystemDefaultHomeSelected: NonNullable<StructuredHostDeps['codexSystemDefaultHomeSelected']>
  onStructuredRequestFailureForErrorMail: NonNullable<StructuredHostDeps['onRequestFailure']>
  chatLaunch: () => Promise<StructuredAgentSessionLaunchContinuation>
  onStructuredIdleProviderDeathForMail: NonNullable<StructuredHostDeps['onIdleProviderDeath']>
  onStructuredUserClosedProviderForMail: NonNullable<StructuredHostDeps['onUserClosedProvider']>
  notifyCrewChanges: (change: ReturnType<typeof crewChatStatusChange>) => void
  onStructuredSessionStatusForMail: (
    summary: Parameters<NonNullable<StructuredHostDeps['onSessionStatusChanged']>>[0]
  ) => void
  workerAutoReleaseActivity: Pick<WorkerAutoReleaseActivity, 'observeChat' | 'observeChatRest'>
  firstWorkRenameRuntime: FirstWorkRenameRuntime
  structuredAgentStatusSinkFn: StructuredAgentSessionStatusSink | null
  onSessionTabsChanged?: () => void
  onStructuredSessionTabHidden: NonNullable<StructuredHostDeps['onSessionTabHidden']>
  structuredChatMessageOwed: NonNullable<StructuredHostDeps['queuedAgentMessageOwed']>
  assertStructuredChatAcquireAdmissible: NonNullable<StructuredHostDeps['assertNoTerminalWriter']>
  botAttentionDeliveryDeps: () => ReturnType<RuntimeBots['botAttentionDeliveryDeps']>
  readOrchestrationForPaneKey: NonNullable<StructuredAttentionDeps['readOrchestration']>
  dispatchMobileNotification: StructuredAttentionDeps['dispatch']
  settleStructuredPrompts: StructuredAttentionDeps['reconcile']
  workerTurnStopReportDeps: Omit<TurnStopReporterDeps, 'openExistingDb'>
  backfillBotBackgroundChats: () => Promise<void>
  /** One bounded pass at host start to close finished task and quiet side chats, then the
   *  detached wake of bot chats a restart held. */
  closeFinishedBotChatsOnStart?: () => void
  /** Piggybacked on the existing idle-sweep tick; runs at most once per day. */
  onIdleSweepTick?: (now: number) => Promise<void> | void
  /** Mail restored before chats could be resolved; run once per install. */
  redriveRestoredStructuredMail: () => void
}

export async function ensureRuntimeStructuredAgentSessionHost(
  context: RuntimeStructuredAgentSessionHostBootstrapContext,
  request?: StructuredAgentSessionHostRequest
): Promise<void> {
  let installs = false
  // Built only when this call installs: deps run install-time work such as each bot's tool-secret sweep.
  await installStructuredAgentSessionHost(() => {
    installs = true
    const logger = createStructuredAgentSessionLogger()
    const nameChat = createStructuredChatNamingHandler(
      structuredChatNamingDeps(
        () => context.requireStore(),
        {
          resolveWorkspace: async (workspaceId) => {
            const target = await context.resolveRuntimeFileTarget(`id:${workspaceId}`)
            const moved =
              target.executionHostId === LOCAL_EXECUTION_HOST_ID
                ? wslMovedChatFolder(context.requireStore(), workspaceId)
                : null
            return { path: moved ?? target.worktree.path, executionHostId: target.executionHostId }
          },
          getAgentEnvResolvers: () => context.getCommitMessageAgentEnvironmentResolvers(),
          resolveNamingEnvironment: (agent) =>
            resolveHostStructuredAgentLaunchEnvironment(
              agent,
              context.requireStore().getSettings()
            ),
          workerTaskTitle: (record) => structuredWorkerOpenTaskTitle(context.openedDb(), record),
          isWorkerChat: (record) => isStructuredWorkerChat(context.openedDb(), record),
          retitleOpenTab: (workspaceId, sessionId) =>
            context.refreshStructuredConversationTabTitle(workspaceId, sessionId)
        },
        logger
      )
    )
    return {
      legacySessionTabIds: context.legacySessionTabIds,
      teammateHomeBots: context.teammateHomeBots,
      hostId: LOCAL_EXECUTION_HOST_ID,
      claimKeyId: context.claimKeyId,
      logger,
      ...context.structuredAgentCatalogDependencies(),
      ...context.botStructuredSessionHostDeps(
        () => context.requireStore(),
        botStructuredSessionWiring
      ),
      usageLimitAutoContinue: context.usageLimitAutoContinueHostDeps(),
      isWorkspaceGone: (workspaceId, hostId) =>
        workspaceRecordGone(context.requireStore(), workspaceId, hostId),
      idleSweep: {
        idleMs: () => nativeChatIdleStopMs(context.requireStore().getSettings()),
        onTick: context.onIdleSweepTick
      },
      idleCompaction: {
        enabled: () => context.requireStore().getSettings().nativeChatIdleCompaction !== false
      },
      nativeChatVisuals: {
        isEnabled: () => context.requireStore().getSettings().nativeChatInlineVisuals !== false
      },
      ...structuredAgentSettingGates(() => context.requireStore().getSettings(), {
        onSettingsChanged: (listener) =>
          context.requireStore().onSettingsChanged?.(() => listener()),
        getAgentEnvResolvers: () => context.getCommitMessageAgentEnvironmentResolvers()
      }),
      workspaceTrust: {
        workspaceTrustSettings: () => context.requireStore().getSettings(),
        workspaceTrustRepoDecision: (location) =>
          structuredChatWorkspaceTrustDecision(location, context.requireStore())
      },
      launchAccountHome: (record, purpose) =>
        context.resolveStructuredAgentLaunchAccountHome(record, purpose),
      openCodeProfileStatus,
      resolveSwitchAccountHome: async (agent, record, permissionMode, model) =>
        agent === record.provider
          ? replacementOpenCodeHome(context.requireStore().getSettings(), model, record.accountHome)
          : context.resolveStructuredAgentSwitchAccountHome(agent, record, permissionMode),
      canSwitchAntigravityAccount: (record) =>
        hostAntigravityChatCanSwitchAccount(
          record,
          context.requireStore().getSettings().antigravityChatAuth
        ),
      awaitHostAccount: () => context.awaitHostAccount(),
      prepareLaunchAccountHome: (...args) => context.prepareLaunchAccountHome(...args),
      prepareSelectedCodexHomeForChat: () => context.prepareSelectedCodexHomeForChat(),
      codexSystemDefaultHomeSelected: () => context.codexSystemDefaultHomeSelected(),
      onRequestFailure: (failure) => context.onStructuredRequestFailureForErrorMail(failure),
      onKeptAgentGone: (id, fence, journal) => {
        void reportKeptWorkerExit(
          context.workerTurnStopReportDeps,
          context.chatLaunch(),
          id,
          fence,
          journal
        ).catch((error: unknown) =>
          console.warn('[orchestration] reporting a kept worker exit failed', id, error)
        )
      },
      // A bot chat's key grants end with the launch they went to, however it ended: a failed
      // start, a death while starting, at rest or mid-request, a close or a stop. A repeat, here or
      // in the two hooks below, ends nothing more, and a later launch's grants stay.
      onLaunchEnded: (ended) => endBotLaunchKeyGrants(ended),
      onIdleProviderDeath: (death) => {
        endBotLaunchKeyGrants(death)
        context.onStructuredIdleProviderDeathForMail(death)
      },
      onUserClosedProvider: (closed) => {
        endBotLaunchKeyGrants(closed)
        context.onStructuredUserClosedProviderForMail(closed)
      },
      bindWorkerRuntime: (sessionId) =>
        bindWorkerRuntime(sessionId, context.getExistingOrchestrationDb),
      readWorkerDockPresence: (sessionId) =>
        context.readWorkerDockSource(workerDockSourceOfSession(sessionId)),
      // Structured chat has no CLI hooks; this projection drives first-work renaming.
      onSessionStatusChanged: (summary, options) => {
        context.notifyCrewChanges(crewChatStatusChange(summary.sessionId))
        context.onStructuredSessionStatusForMail(summary)
        context.workerAutoReleaseActivity.observeChat(summary)
        nameChat(summary, options)
        void maybeAutoRenameWorkspaceOnFirstStructuredTurn(
          summary,
          options,
          firstWorkRenameDeps(context.requireStore(), context.firstWorkRenameRuntime)
        )
      },
      onSessionAtRest: (sessionId) => context.workerAutoReleaseActivity.observeChatRest(sessionId),
      statusSink: workerDockFailureSink(context.structuredAgentStatusSinkFn, {
        withOrchestrationDb: context.withOrchestrationDb
      }),
      conversationNaming: nameChat,
      onSessionTabsChanged: context.onSessionTabsChanged,
      botWorkspaceCheck: () => {
        const store = context.requireStore()
        const botIndex = indexWorkspaceBots(store)
        return (location) =>
          botOwnerOf(store, location, { botIndex, localAncestorsOnly: true }) !== null
      },
      onSessionTabHidden: (sessionId) => context.onStructuredSessionTabHidden(sessionId),
      queuedAgentMessageOwed: (sessionId, from) =>
        context.structuredChatMessageOwed(sessionId, from),
      assertNoTerminalWriter: (record) => context.assertStructuredChatAcquireAdmissible(record),
      attentionDelivery: createStructuredAttentionMobileDelivery({
        isFinishSnoozed: (paneKey, news) =>
          isPhoneFinishSnoozed(context.requireStore(), paneKey, news),
        readNotificationSettings: () => context.requireStore().getSettings().notifications,
        readWorkspaceLabels: (scope) =>
          readStructuredAttentionWorkspaceLabels(context.requireStore(), scope),
        ...context.botAttentionDeliveryDeps(),
        // The same contexts the session's chat row carries.
        readOrchestration: (paneKey) => context.readOrchestrationForPaneKey(paneKey),
        dispatch: context.dispatchMobileNotification.bind(context),
        reconcile: (state) => context.settleStructuredPrompts(state)
      }),
      createTurnAttention: () =>
        chatWorkerTurnStopReporter({
          ...context.workerTurnStopReportDeps,
          openExistingDb: () => context.getExistingOrchestrationDb()
        }),
      // Re-read dispatch ownership each sweep; absence of a database cannot keep the worker alive.
      hasOpenDispatch: (record, settlement, pastDecidedRests) => {
        const db = context.openedDb()
        if (!db || !structuredWorkerOwesWork(db, record, pastDecidedRests)) {
          return false
        }
        if (settlement) {
          const revision = db.workerStatusRevision
          settlement.dispatchBlocked = () =>
            context.openedDb() === db && db.workerStatusRevision === revision
        }
        return true
      },
      hasActiveWorkerDispatch: (sessionId) =>
        structuredChatHasActiveDispatch(context.getExistingOrchestrationDb(), sessionId),
      // Workers fall back to Ask when a CLI meets its launch floor and only predates Auto; regular chats keep the upgrade prompt.
      autoVersionFallback: (agent, installed, minimum, sessionId) =>
        resolveStructuredWorkerIdentityForRoot(sessionId, context.getExistingOrchestrationDb()) !==
          null && acpAutoVersionFallbackAllowed(agent, installed, minimum)
    }
  }, request).then(async (host) => {
    await context.backfillBotBackgroundChats()
    if (installs) {
      // Claude can clean up within seconds of a wake, before the first scheduled sweep.
      void keepOpenClaudeConversations(host.deps.store).catch(() => {})
      context.redriveRestoredStructuredMail()
      context.closeFinishedBotChatsOnStart?.()
    }
  })
}

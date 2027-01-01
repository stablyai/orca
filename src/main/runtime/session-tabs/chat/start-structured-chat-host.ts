import { isOwnerWork, workPersonOfSession } from '../../../bots/team-share/work-person'
import { scheduleLazyCompileCacheRelease } from '../../../shutdown-hooks/compile-cache-release'
import { resolveOutboundWorkspaceLocation } from '../../events/outbound-webhooks/agent-lifecycle-publisher'
import { getActiveChatOrchestrationCorrelation } from '../../orchestration/workers/chat-worker-dispatches'
import type { RuntimeStructuredAgentSessionHostBootstrapContext as ChatHostBootstrap } from '../../agent-session/installation/runtime-structured-agent-session-bootstrap'
import type { StructuredAgentSessionHostRequest } from '../../agent-session/installation/structured-agent-session-runtime'
import type { ChatWorkerRuntimeEvents } from '../../orchestration/workers/turn-stops/chat-worker-runtime-events'
import { structuredHostBotChatSweeps } from '../../workspaces/process-listing/structured-host-bot-chat-sweeps'
import { agentModelCatalogDeps } from './agent-model-catalog-deps'
import { botChatHostDeps } from './bot-chat-host-deps'
import type { SelectedCodexHomeForChat } from './selected-codex-home-for-chat'
import type { StructuredChatHost, StructuredChatHostDeps } from './structured-chat-host-contract'

/** What the host asks of the part that starts it. */
type ChatHostOwner = Pick<
  StructuredChatHost,
  'cliWriterGuard' | 'structuredAccountHomes' | 'structuredAgentLaunchEnv'
> & {
  readonly chatWorkerEvents: ChatWorkerRuntimeEvents
  readonly selectedCodexHomeForChat: SelectedCodexHomeForChat
}

/** Installs the structured chat host, or joins the one already installed. */
export async function startStructuredChatHost(
  deps: StructuredChatHostDeps,
  owner: ChatHostOwner,
  request?: StructuredAgentSessionHostRequest
): Promise<void> {
  const { ensureRuntimeStructuredAgentSessionHost } =
    await import('../../agent-session/installation/runtime-structured-agent-session-bootstrap')
  await ensureRuntimeStructuredAgentSessionHost(
    {
      ...storageDeps(deps),
      ...accountDeps(owner),
      ...sessionEventDeps(deps, owner),
      structuredAgentCatalogDependencies: () => agentModelCatalogDeps(deps, owner),
      botStructuredSessionHostDeps: (requireStore, wire) =>
        botChatHostDeps(deps, requireStore, wire),
      usageLimitAutoContinueHostDeps: () => deps.usageLimits().usageLimitAutoContinueHostDeps(),
      ...structuredHostBotChatSweeps(deps.host.service)
    },
    request
  )
  // Starts watches not yet running once the host has served: a failed first start or a teardown retries here.
  deps.commands().startPullRequestWatches()
  scheduleLazyCompileCacheRelease()
}

function storageDeps({ host, orchestration, chats, commands, agents }: StructuredChatHostDeps) {
  return {
    legacySessionTabIds: host.inputs.legacyStructuredSessionTabIds,
    teammateHomeBots: chats().teammateHomeBots,
    claimKeyId: host.agentSessionClaimSigner.keyId,
    requireStore: () => host.requireStore(),
    resolveRuntimeFileTarget: (selector) => commands().resolveRuntimeFileTarget(selector),
    getCommitMessageAgentEnvironmentResolvers: () =>
      host.accounts.getCommitMessageAgentEnvironment(),
    awaitHostAccount: () => host.accounts.prepareHostAgentLaunch(null),
    openedDb: () => orchestration.openedDb,
    getExistingOrchestrationDb: () => orchestration.getExistingOrchestrationDb(),
    withOrchestrationDb: (write) => orchestration.withOrchestrationDb(write),
    readWorkerDockSource: (source) => orchestration.openedDb?.workerDockSources.read(source),
    readOrchestrationForPaneKey: (paneKey) =>
      agents.agentOrchestrationProjection.getForPaneKey(paneKey)
  } satisfies Partial<ChatHostBootstrap>
}

function accountDeps({
  cliWriterGuard,
  structuredAccountHomes,
  selectedCodexHomeForChat
}: ChatHostOwner) {
  return {
    resolveStructuredAgentLaunchAccountHome: (record, purpose) =>
      structuredAccountHomes.resolveForRecord(record, purpose),
    // Codex's launch prepares its selected account again, so here it's only read: prepared once.
    resolveStructuredAgentSwitchAccountHome: (agent, record, permissionMode) =>
      structuredAccountHomes.resolve(agent, agent === 'codex' ? 'read' : 'launch', {
        worktree: `id:${record.location.workspaceId}`,
        location: record.location,
        launchDirectory: record.launchDirectory,
        ...(permissionMode ? { permissionMode } : {})
      }),
    prepareLaunchAccountHome: (...args) => structuredAccountHomes.prepareForRecord(...args),
    prepareSelectedCodexHomeForChat: () => selectedCodexHomeForChat.prepare(),
    codexSystemDefaultHomeSelected: () => structuredAccountHomes.codexSystemDefaultSelected(),
    assertStructuredChatAcquireAdmissible: (record) =>
      cliWriterGuard.assertChatAcquireAdmissible(record)
  } satisfies Partial<ChatHostBootstrap>
}

/** Who hears what a chat does: mail, workers, the crew, bots, notifications and the chat's own tab. */
function sessionEventDeps(
  { host, orchestration, events, bots, mail, chats, workers, threads }: StructuredChatHostDeps,
  { chatWorkerEvents }: ChatHostOwner
) {
  const { structuredSessionMail } = mail
  return {
    refreshStructuredConversationTabTitle: (workspaceId, sessionId) =>
      chats().refreshStructuredConversationTabTitle(workspaceId, sessionId),
    onStructuredRequestFailureForErrorMail: (failure) => chatWorkerEvents.requestFailed(failure),
    chatLaunch: () => chats().structuredAgentSessionLaunchContinuation.continued,
    onStructuredIdleProviderDeathForMail: (death) => chatWorkerEvents.providerDiedIdle(death),
    onStructuredUserClosedProviderForMail: (closed) => chatWorkerEvents.closedByUser(closed),
    notifyCrewChanges: (change) => orchestration.crewChanges.notify(change),
    onStructuredSessionStatusForMail: (summary) => structuredSessionMail.onStatus(summary),
    onSessionTabsChanged: () => events.worktreeRowsChanges?.changed(),
    onStructuredSessionTabHidden: (sessionId) => {
      structuredSessionMail.onTabHidden(sessionId)
      threads().chatTabHidden(sessionId)
    },
    structuredChatMessageOwed: (sessionId, from) => structuredSessionMail.owed(sessionId, from),
    redriveRestoredStructuredMail: () => mail.redriveRestoredStructuredMail(),
    workerAutoReleaseActivity: workers().workerAutoReleaseActivity,
    workerTurnStopReportDeps: {
      ...workers().workerTurnStopReportDeps,
      chatTurnEndInferred: workers().chatWorkerModelWait.turnEndInferred
    },
    firstWorkRenameRuntime: host.service,
    structuredAgentStatusSinkFn: host.inputs.structuredAgentStatusSink,
    botAttentionDeliveryDeps: () => bots.botAttentionDeliveryDeps(),
    // Gives installed bots' older background chats their rows once the chat host is up.
    backfillBotBackgroundChats: async () => {
      if (bots.wiredBots().length === 0) {
        return
      }
      const { backfillInstalledBotBackgroundChats } =
        await import('../../../bots/runs/bot-background-chat-backfill')
      await backfillInstalledBotBackgroundChats(() => bots.wiredBots())
    },
    dispatchMobileNotification: (event, retry) => events.mobileNotifications.dispatch(event, retry),
    settleStructuredPrompts: (state) => events.promptSettlements.settle(state),
    onStructuredTurnLifecycle: (event, summary) => {
      if (event.type === 'end' || !events.outboundWebhooks.hasPotentialRecipients()) {
        return
      }
      try {
        const scope = event.type === 'prompt' ? event.prompt.scope : event.completion.scope
        const sessionId =
          event.type === 'prompt' ? event.prompt.sessionId : event.completion.sessionId
        if (!isOwnerWork(workPersonOfSession(host.service, sessionId))) {
          return
        }
        const location = resolveOutboundWorkspaceLocation({
          store: host.store,
          rawWorkspaceId: scope.workspaceId,
          executionHostId: scope.executionHostId
        })
        events.agentLifecycle.publishStructuredTurnEvent({
          hostId: host.runtimeId,
          executionHostId: location.executionHostId,
          event,
          summary,
          workspaceId: location.workspaceId,
          orchestration: getActiveChatOrchestrationCorrelation(orchestration.openedDb, sessionId)
        })
      } catch (error) {
        console.warn(
          '[outbound-webhooks] Failed to publish structured turn lifecycle event:',
          error
        )
      }
    }
  } satisfies Partial<ChatHostBootstrap>
}

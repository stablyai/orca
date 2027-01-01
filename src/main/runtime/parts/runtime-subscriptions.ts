import { announceAgentCliUpdatesFinished } from '../../agent-cli-update/agent-cli-update-events'
import { configureRuntimeAiVaultSessionSources } from '../../ai-vault/discovery/ai-vault-session-sources-registry'
import { announceCodexHistorySizeChanges } from '../../codex/history/disk-usage/codex-history-size-events'
import { installGitHubProjectAccounts } from '../../github/accounts/github-project-account'
import { setPRConflictSummaryRemoteFetches } from '../../github/pull-requests/conflicts/conflict-summary'
import { syncPRAutoRefreshCadence } from '../../github/pull-requests/refresh/pr-auto-refresh-cadence-sync'
import { registerDetectedWorktreeScanInvalidation } from '../../workspaces/catalog/register-detected-worktree-scan-invalidation'
import { configureHostReadableTranscriptPathSources } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import { onWorktreeCatalogHeadsPatched } from '../../workspaces/catalog/repo-worktree-catalog-owner'
import { registerWorktreeChangeInvalidator } from '../../workspaces/catalog/worktree-change-invalidators'
import { watchManualAccountSwitches } from '../agent-session/installation/manual-switch-limited-agents'
import { publishNativeChatPreferenceChanges } from '../agent-session/launch/runtime-native-chat-preference-events'
import { followAgentChanges } from '../agent-session/status/follow-agent-changes'
import { publishSettingsChanges } from '../client/settings/runtime-settings-change-events'
import { publishWorkspaceViewChanges } from '../client/settings/runtime-workspace-view-change-events'
import * as BotHosts from '../construction/lazy-bot-runtime-hosts'
import { installRuntimeTerminalViewAttributes } from '../construction/runtime-terminal-view-attributes'
import { watchPairedServerAskListening } from '../orchestration/federation/paired-server-asks/paired-server-ask-listening'
import { registerConptyDa1OverrideInstaller } from '../terminal/output/terminal-model-query-authority'
import { connectWindowOwnership } from '../window-ownership/connect-window-ownership'
import { createBotHomeTabGuard } from '../window-ownership/window-bot-home-tab-lock'
import { registerWorktreeCatalogRoutes } from '../workspaces/catalog/worktree-catalog-live-route'
import type { RuntimeParts } from './runtime-part-list'

/** Connects the built parts to each other and to the host. Each step may rely on the ones above it. */
export function startRuntimeSubscriptions(parts: RuntimeParts): void {
  connectHost(parts)
  // A graph sync places a restarted pane's new process: its resumed agent may have reported already.
  parts.window.graphSyncCallbacks.push(() =>
    parts.recovery.terminalWorkerRestartResume.recheckHeldPanes()
  )
  parts.commands.automationController.botChat = async (bot, id) => {
    const { botChatTakingMail } = await import('../rpc/methods/bots/chats/chat-reach')
    const chat = await botChatTakingMail(parts.host.service, bot, id)
    const link = chat && parts.bots.getExternalConversationSeam()?.linkForSession(chat.sessionId)
    return chat && { title: chat.title, inThread: link?.bot?.kind === 'bot' }
  }
  parts.commands.automationController.localTriggerRefs = (bot, on, saved) =>
    import('../../local-connectors/message-trigger-refs').then(({ withLocalTriggerRefs }) =>
      withLocalTriggerRefs(parts.host.service, bot, on, saved)
    )
  parts.commands.automationController.resultPlaces = async (...args) => {
    const { resultPlaceLookup } = await import('../../bots/runs/bot-result-place')
    return resultPlaceLookup(
      parts.host.service,
      () => parts.bots.getConnectorCloud()?.refResolver() ?? null,
      () => parts.bots.getConnectorCloud()?.cloudFeatures() ?? null
    )(...args)
  }
  parts.commands.automationController.botHasOtherExternalReach = (botId) =>
    parts.bots.imessageHost?.connectedBotId() === botId
  parts.commands.automationController.onBotExternalAutomationPending = (botId, pending) => {
    parts.bots.records.setPendingExternalReach(botId, 'automation', pending)
  }
  parts.commands.automationController.onBotExternalAutomationChanged = async (
    botId,
    transition
  ) => {
    if (!parts.host.store) {
      return false
    }
    try {
      await parts.bots.records.syncExternalReach(
        botId,
        transition === 'gained' ? { gained: 'automation' } : { lost: 'automation' }
      )
      return true
    } catch (error: unknown) {
      console.warn('[bots] could not sync external-reach permission after automation change', error)
      return false
    }
  }
  followAgentChanges(parts)
  parts.threads.start()
  publishHostChanges(parts)
  connectWindowOwnership(parts, () => BotHosts.localBotGroupsForOwnership(parts.host.service))
  parts.window.windowOwnership.setBotHomeTabGuard(createBotHomeTabGuard(() => parts.bots.records))
  parts.records.terminalIdentity.handleTouches.listenPty((ptyId) =>
    parts.layout.workspaceLayoutStream.markRemoteHandlesDirty(ptyId ?? undefined)
  )
}

/** Process-wide readers that serve whichever runtime was built last. */
function connectHost({
  host,
  catalog,
  commands,
  tabs,
  agents,
  screens,
  workspaces
}: RuntimeParts): void {
  const { store, getAdditionalAiVaultCodexHomePaths, subscribeAgentStatusRowChanges } = host.inputs
  installGitHubProjectAccounts(store, () => catalog.resolvedWorktrees.peek()?.worktrees ?? [])
  host.machineName.start()
  // Host start: drop what a crashed run's staged saves left in the staging folder.
  commands.files.stagedSaves.sweepOrphans()
  tabs.wireSessionTabLists(store?.parts.mobileTabSelections?.getMobileClientTabSelections?.())
  subscribeAgentStatusRowChanges((paneKey) => agents.onAgentStatusRowChanged(paneKey))
  // Headless serve skips registerCoreHandlers but still needs managed-Codex/WSL/folder AiVault sources.
  configureRuntimeAiVaultSessionSources(store, getAdditionalAiVaultCodexHomePaths ?? undefined)
  if (getAdditionalAiVaultCodexHomePaths) {
    configureHostReadableTranscriptPathSources({
      getAdditionalCodexHomePaths: getAdditionalAiVaultCodexHomePaths
    })
  }
  // ConPTY spawn marks can follow emulator creation; retrofit DA1.
  registerConptyDa1OverrideInstaller((ptyId) =>
    screens.headlessModels.ensureNativeWindowsConptyDa1Override(ptyId)
  )
  // Apply renderer changes to live emulators too: cursor query parity and per-PTY OSC color reset.
  installRuntimeTerminalViewAttributes(() => screens.headlessTerminals.values())
  // Conflict previews and create refreshes must queue through one fetch owner.
  setPRConflictSummaryRemoteFetches(workspaces.remoteFetches)
}

/** Turns changes to the store, the worktree catalog and the bots into notices for clients. */
function publishHostChanges({ host, catalog, events, commands, bots }: RuntimeParts): void {
  const { store, service } = host
  const emit = events.emitClientEvent
  const onSettingsChanged = store?.onSettingsChanged?.bind(store)
  // Bot hosts install with the bot subsystems: at once for a profile that loaded them.
  const withBotHosts = BotHosts.botHostInstaller(service)

  // Headless hosts must register both invalidators themselves; they never load desktop IPC.
  registerDetectedWorktreeScanInvalidation()
  registerWorktreeChangeInvalidator((repoId) => catalog.invalidateWorktreeCatalog(repoId))
  onWorktreeCatalogHeadsPatched(() => catalog.invalidateResolvedWorktreeCache())
  registerWorktreeCatalogRoutes(store, (id) => events.workspaceChanges.publishCatalog(id))
  publishWorkspaceViewChanges(store, emit)
  withBotHosts((hosts) => hosts.publishBotViewChanges(store, service))
  publishNativeChatPreferenceChanges(store, emit)
  publishSettingsChanges(store, emit)
  // Every listed bot carries these, and a computer without bots still tells its other windows.
  onSettingsChanged?.((updates) => {
    if (updates.botCodeWork ?? updates.botQuestions ?? updates.botWorkIntro) {
      service.parts.bots.notifyConnectorStatusChanged()
    }
  })
  watchManualAccountSwitches(service, store)
  events.wireActivityMarkChanges()
  announceAgentCliUpdatesFinished(emit)
  announceCodexHistorySizeChanges(() => events.workspaceChanges.notifyCodexHistorySizeChanged())
  commands.automationController.promptsWithdrawn = BotHosts.settlesWithdrawnGroupTurns(service)
  withBotHosts((hosts) => {
    bots.setBotSessions(hosts.botSessionHooks(service))
    bots.setBotChatTree(hosts.runtimeBotChatTreeIndex(service))
    commands.automationController.botChat = hosts.withGroupRoomChats(
      service,
      commands.automationController.botChat
    )
    hosts.followBotPermissionDefault(service, onSettingsChanged)
  })
  watchPairedServerAskListening(service, onSettingsChanged)
  syncPRAutoRefreshCadence(store)
}

import type { RuntimeAutomationCommandSurface } from './integrations/automations/runtime-automation-command-surface'
import type { BotSessionHooks } from '../bots/bot-turn-ended'
import { UNSET_BOT_SESSION_HOOKS } from '../bots/bot-session-hooks-unset'
import { join } from 'node:path'
import type { AgentStatusOrchestrationContext } from '../../shared/agent-status/contracts/agent-status-types'
import type { BotAccessRequestWatch } from '../bots/access/bot-access-request-watch'
import type { ConnectorGitHubInstallations } from '../connector-cloud/connector-github-installations'
import type { InstalledTelegramHost, TelegramHostService } from '../telegram/telegram-host-install'
import type { IMessageHost } from '../imessage/imessage-host'
import type { InstalledLarkHost, LarkHostService } from '../lark/lark-host-install'
import { BotChangeNotices } from '../bots/bot-change-notices'
import { deleteAutomationsOfBot } from '../bots/automations/bot-automations-removal'
import { syncBotAutomationAgents } from '../bots/automations/bot-automation-agent-sync'
import { BotController } from '../bots/bot-controller'
import {
  BotLookAroundStore,
  lookAroundFileIo,
  lookAroundStoreFile
} from '../bots/bot-look-around-store'
import { botsRootFolder, localBotHomeFilesystem } from '../bots/bot-home'
import { journaledItemsNotice } from '../bots/bot-memory-journal-runtime'
import { botMemoryEditorSave } from '../bots/bot-memory-editor-save'
import { hostSalvageStore } from '../bots/bot-memory-salvage-store'
import type { BotSharePicksStore } from '../bots/sharing/bot-share-picks-store'
import type { BotShareDownloadPolicy } from '../bots/sharing/bot-share-receive'
import type { BotShareService } from '../bots/sharing/bot-share-service'
import { LazyBotShareServices, type BotShareClientSource } from './orca-runtime-bot-shares'
import { runtimeBotWork, type BotWorkRuntime } from '../bots/bot-work-runtime'
import type { WorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { WorkspaceLineage } from '../../shared/worktree/lineage-types'
import { BotsDbWorkerClient } from '../bots/db-worker/bots-db-worker-client'
import { profileAccountUserId } from '../orca-profiles/profile-account-user-id'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import {
  revokeDeletedBotShareDevices,
  type BotShareDevices
} from '../bots/team-share/bot-share-access'
import type { PhoneAccountAccess } from '../phone-account-access/phone-account-access'
import type { BotInviteCloudCall } from '../bots/team-share/bot-invite-email'
import { OrcaRuntimeWithRepositoryCommands } from './construction/runtime-repository-command-state'
import { watchBotSettingsChangeSources } from '../bots/settings/bot-settings-change-sources'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import type { BotChatTreeIndex } from '../bots/chat-tree/bot-chat-tree-index'
import { BotChatTreeWorkerCache } from '../bots/chat-tree/bot-chat-tree-worker-cache'
import { pairedBotRosterCache } from '../bots/hosts/paired-bot-rosters'
import type { DispatchRowChange } from './orchestration/db/worker-status-notice'
import { runtimeBotItems } from '../bots/runtime-bot-items'
import { botItemOfReport } from '../bots/bot-item-report-fact'
import { botItemOwnerOfMail } from '../bots/bot-item-owner-admission'
import { UnsettledBotSessions } from '../bots/bot-unsettled-sessions'
import { ProjectBoundBotMcpScopes } from '../bots/project-bound-bot-mcp-scopes'

export abstract class OrcaRuntimeWithBots extends OrcaRuntimeWithRepositoryCommands {
  /** The RPC server's teammate devices of shared bots, set as it is made; null without one. */
  botShareDevices: BotShareDevices | null = null
  /** Phones opened by sign-in; null on a host without Orca Cloud. */
  phoneAccess: Pick<PhoneAccountAccess, 'renew' | 'phones' | 'teammates'> | null = null

  private readonly shareHostKeyListeners = new Set<() => void>()

  /** The RPC server loaded its pairing identity: held messages now have a key to be sealed to, which
   *  the connector's hello publishes (hostKey). */
  onBotShareHostKeyReady(listener: () => void): () => void {
    this.shareHostKeyListeners.add(listener)
    return () => this.shareHostKeyListeners.delete(listener)
  }

  notifyBotShareHostKeyReady(): void {
    for (const listener of this.shareHostKeyListeners) {
      listener()
    }
  }

  /** Ends each teammate's own workspace whose share of the agent is gone (`teammate-workspace-frame`). */
  abstract endUnsharedTeammateWorkspaces(opts?: { inventory?: boolean }): Promise<void>

  /** This host's signed-in Orca Cloud calls, set where its connector installs (desktop, serve, orcad). */
  botCloudAuth: BotInviteCloudCall | null = null

  /** Set at construction (orcad: as its account installs); a profile switch publishes another
   *  active profile while this store lives on. */
  protected servedOrcaProfileId: string | null = null

  serveOrcaProfile(profileId: string): void {
    if (this.servedOrcaProfileId && this.servedOrcaProfileId !== profileId) {
      this.botItems.slackDrain?.resetForSwitch()
    }
    this.servedOrcaProfileId = profileId
  }
  /** The host's access-request store, once the desktop connector starts it; null on a host without one. */
  botAccessWatch: Pick<BotAccessRequestWatch, 'list' | 'answered' | 'cachedPendingCount'> | null =
    null
  /** The host's GitHub orgs as its connector says them; null on a host without a connector. */
  connectorGitHubInstallations: Pick<ConnectorGitHubInstallations, 'track'> | null = null
  /** Local Telegram host lifecycle manager; lazily initialized once configured or setup starts. */
  telegramHost: TelegramHostService | null = null
  telegramHostLifecycle: Omit<InstalledTelegramHost, 'stop'> | null = null
  /** Local Feishu/Lark host lifecycle manager; lazily initialized once a bot has a Lark app or setup starts. */
  larkHost: LarkHostService | null = null
  larkHostLifecycle: Omit<InstalledLarkHost, 'stop'> | null = null
  imessageHost: IMessageHost | null = null

  private readonly botWriteListeners = new Set<() => void>()
  readonly unsettledBotSessions = new UnsettledBotSessions()

  override beforeEditorSave(path: string): Promise<((saved: string) => void) | null> {
    return botMemoryEditorSave(path, {
      bots: () => this.bots.list(),
      botsRoot: botsRootFolder,
      fs: localBotHomeFilesystem,
      record: this.bots.memory
    })
  }

  /** Every bot record save or removal on this host, for its own readers (webhooks, avatars, the
   *  connector's hello); clients hear `botsChanged`. */
  onBotsWritten(listener: () => void): () => void {
    this.botWriteListeners.add(listener)
    return () => this.botWriteListeners.delete(listener)
  }

  readonly bots = new BotController({
    getStore: () => this.store,
    notifyBotsWritten: (catalogChanged) => {
      this.botChatTreeIndex?.botCatalogChanged()
      if (catalogChanged) {
        this.notifyReposChanged()
      } else {
        this.projectBoundMcpScopes.sync()
      }
      this.botWriteListeners.forEach((listener) => listener())
      this.botChangeNotices.changed({ kinds: ['bot'] })
    },
    createFolderWorkspace: async (input) =>
      (await this.projectGroups.createFolderWorkspace(input)).folderWorkspace,
    deleteFolderWorkspace: (id) =>
      this.projectGroups.deleteFolderWorkspace(id, {
        discardUnsavedDrafts: true,
        allowBotHome: true
      }),
    deleteBotAutomations: (botId) =>
      deleteAutomationsOfBot(this.store?.listAutomations?.() ?? [], botId, (id) =>
        this.deleteAutomation(id)
      ),
    botAgentChanged: (bot) =>
      void syncBotAutomationAgents(this.store?.listAutomations?.() ?? [], bot, (entries) =>
        this.updateAutomations(entries)
      ).catch((error: unknown) => {
        console.warn("[bots] could not move the bot's automations to its new agent", error)
      }),
    leaveBotGroups: (botId) => this.leaveBotGroups(botId),
    botsRoot: () => botsRootFolder(),
    slackIconsRoot: () => join(getProfileUserDataPath(), 'bot-slack-icons'),
    filesystem: localBotHomeFilesystem,
    accountUserId: () =>
      this.servedOrcaProfileId
        ? profileAccountUserId(this.servedOrcaProfileId, getProfileUserDataPath())
        : null,
    forgetBot: async (botId) => {
      const pendingPicks = this.botSharePicks()
      void pendingPicks.then((picks) => picks.forget(botId)).catch(() => undefined)
      this.lookAround.forget(botId)
      this.unsettledBotSessions.forget(botId)
      void this.botWork.forgetBot(botId)
      await this.botItems.forgetBot(botId)
      this.bots.memory.removed(botId)
      const salvage = hostSalvageStore()
      void salvage.forget(botId).catch(() => undefined)
      // A deleted agent leaves no teammate workspace or device that reached it.
      await this.endUnsharedTeammateWorkspaces()
      await revokeDeletedBotShareDevices(this.botShareDevices, botId)
      void (
        this.telegramHost
          ? this.telegramHost.forgetBot(botId)
          : this.telegramHostLifecycle?.startIfConfigured().then((h) => h?.forgetBot(botId))
      )?.catch(() => undefined)
      void this.larkHost?.forgetBot(botId).catch(() => undefined)
      void this.bots.slackIcons.forget(botId).catch(() => undefined)
    }
  })

  private readonly projectBoundMcpScopes = new ProjectBoundBotMcpScopes({
    bots: this.bots,
    getStore: () => this.store ?? undefined,
    notifyMcpServersChanged: () => this.notifyMcpServersChanged(),
    botsChanged: (scope) => this.botChangeNotices.changed(scope)
  })

  private readonly shareServices = new LazyBotShareServices({
    listAutomations: () => this.store?.listAutomations?.() ?? [],
    listRepos: () => this.listRepos()
  })

  /** Each bot's last published picks on this host; kept apart from the cloud client so a delete
   *  clears them on a runtime that never shares. */
  botSharePicks(): Promise<BotSharePicksStore> {
    return this.shareServices.picks()
  }

  /** The desktop app hands in its Orca Cloud client and where shared bots download; the headless
   *  runtime has none. */
  setBotShareClient(client: BotShareClientSource, download: BotShareDownloadPolicy): void {
    this.shareServices.setClient(client, download)
  }

  /** Sharing bots by link, loaded and made on first use (it needs the app's data folder). */
  botShares(): Promise<BotShareService> {
    return this.shareServices.service()
  }

  /** The scheduler's per-automation lane once bot automations bind to it; until then nothing runs there. */
  inAutomationLane: <T>(automationId: string, operation: () => Promise<T>) => Promise<T> = (
    _automationId,
    operation
  ) => operation()

  private botSessionHooks: BotSessionHooks = UNSET_BOT_SESSION_HOOKS

  /** Set by the runtime: a bot turn ended (bot-request-outcome.ts); a member session's group room;
   *  a bot's other chats lately; an owner item change's mail. */
  get botSessions(): BotSessionHooks {
    return this.botSessionHooks
  }

  /** With the real hooks in, item mail a restart left owed goes out, scheduler or not. */
  set botSessions(hooks: BotSessionHooks) {
    this.botSessionHooks = hooks
    this.botItems.startRecovery()
    this.botJournal.catchUp()
  }

  /** Each bot's looks and Up next, on this host. */
  readonly lookAround = new BotLookAroundStore(
    lookAroundFileIo(() => lookAroundStoreFile(getProfileUserDataPath())),
    (runSessions) => {
      // A look or tidy-up marks its run's chat as no chat of the bot's.
      this.botChatTreeIndex?.lookAroundChanged(runSessions)
      this.botChangeNotices.changed({ kinds: ['lookAround', 'chats'] })
    }
  )

  /** Each pane's Dispatch, as worktree ps reads it, for bot Activity. */
  agentOrchestrationByPaneKey(): Record<string, AgentStatusOrchestrationContext> | undefined {
    return this.agentProjections.orchestrationReply.current()
  }

  /** The paired servers' rosters as last read, for an `@` pick and a send that misses here. */
  readonly pairedBotRosters = pairedBotRosterCache(this)

  /** What the work record reads: orchestration, worktrees and the conversation store. */
  private readonly botWorkRuntime: BotWorkRuntime = {
    getOrchestrationDb: () => this.getOrchestrationDb(),
    resolveOrchestrationWorkerServer: (selector) => this.resolveOrchestrationWorkerServer(selector),
    callOrchestrationWorkerServer: (...args) => this.callOrchestrationWorkerServer(...args),
    getOrchestrationFleetAgentStatusSnapshot: (...args) =>
      this.getOrchestrationFleetAgentStatusSnapshot(...args),
    ensureStructuredAgentSessionHost: () => this.ensureStructuredAgentSessionHost(),
    // Read per call: the host binds it after this field initializes.
    getAgentStatusSnapshotFn: () => this.getAgentStatusSnapshotFn?.() ?? [],
    showManagedTerminalWorkspace: (...args) => this.showManagedTerminalWorkspace(...args),
    linkStore: () => this.store
  }

  /** The runtime's one bots DB worker: every bot store's SQL runs in it, off this thread. */
  private readonly botsDb = this.createBotsDbWorkerClient()

  /** Which worker each bot conversation's code work went to. */
  readonly botWork = runtimeBotWork(this.botWorkRuntime, this.botsDb)

  private readonly botJournal = journaledItemsNotice(this, (scope) =>
    this.botChangeNotices.changed(scope)
  )

  /** What each bot is doing for its owner and needs from them, on this host. */
  readonly botItems = runtimeBotItems({
    db: this.botsDb,
    workRuntime: this.botWorkRuntime,
    bots: () => this.bots.list(),
    store: () => this.store,
    // Closed items also go to each bot's memory/journal/.
    notify: (scope) => this.botJournal(scope),
    announcedQuestions: this.mobileNotifications,
    sendMail: (mail) => this.botSessions.sendItemMail(mail),
    orchestrationDb: () => this.getExistingOrchestrationDb()
  })

  protected override structuredMailReportItem = botItemOfReport(this.botItems)

  /** Called while fields initialize, so an override must not read its own class's fields. Its worker
   *  entry is build output; test runtimes run the same handler in process instead. */
  protected createBotsDbWorkerClient(): BotsDbWorkerClient {
    return new BotsDbWorkerClient()
  }

  protected override structuredMailItemOwner = botItemOwnerOfMail(() => this.bots.list())

  protected readonly botItemDispatchHolds = {
    writeRevision: () => this.botItems.itemWrites.value,
    readHeldDispatches: async (dispatchIds: readonly string[]) => {
      try {
        const store = await this.botItems.existingStore(false)
        if (!store) {
          return new Set<string>()
        }
        const holds = await store.activeCleanupHolds({
          dispatches: dispatchIds,
          prs: [],
          automations: []
        })
        return holds.verified ? new Set(holds.dispatches) : ('unverified' as const)
      } catch {
        return 'unverified' as const
      }
    }
  }

  declare deleteAutomation: RuntimeAutomationCommandSurface['deleteAutomation']
  declare updateAutomations: RuntimeAutomationCommandSurface['updateAutomations']
  abstract notifyMcpServersChanged(): void

  protected abstract leaveBotGroups(botId: string): Promise<void>

  abstract listWorkspaceLineage(): Promise<Record<WorkspaceKey, WorkspaceLineage>>

  abstract showManagedTerminalWorkspace(
    ...args: Parameters<BotWorkRuntime['showManagedTerminalWorkspace']>
  ): ReturnType<BotWorkRuntime['showManagedTerminalWorkspace']>

  /** Debounced `botsChanged` for clients showing a bot; every source of change calls it. */
  protected readonly botChangeNotices = new BotChangeNotices({
    emit: (scope) => this.emitBotsChanged(scope),
    hasBots: () => this.bots.list().length > 0,
    needsYouCounts: () => this.botItems.needsYouCounts(Date.now())
  })

  /** Each bot's chats-tree base between reads, kept from the record store's and database's own
   *  changes; set once the runtime is built (bot-chat-tree-host). */
  botChatTreeIndex: BotChatTreeIndex | null = null
  /** Settled workers the chats tree read, kept until their Dispatch's rows change. */
  readonly botChatTreeWorkers = new BotChatTreeWorkerCache()

  // Every window's and phone's settings rows re-read on what changes them from outside their settings.
  protected readonly stopSettingsChangeSources = watchBotSettingsChangeSources((botId) =>
    this.botChangeNotices.changed({ kinds: ['settings'], ...(botId ? { botIds: [botId] } : {}) })
  )

  notifyProjectBoundBotMcpScopesChanged(): void {
    this.projectBoundMcpScopes.changed()
  }

  notifyBotsChanged = (scope: BotChangeScope = {}): void => this.botChangeNotices.changed(scope)

  /** Connector settings can change before this host has any bots. */
  notifyConnectorStatusChanged = (): void => this.botChangeNotices.connectorStatusChanged()
  readonly notifySharedBotsChanged = (): void => this.emitBotsChanged({ kinds: ['bot'] })
  private emitBotsChanged(scope: BotChangeScope): void {
    this.notifier?.botsChanged?.(scope)
    this.emitClientEvent({ type: 'botsChanged', ...scope })
  }
  notifyBotAccessRequestsChanged = (): void => this.botChangeNotices.changed({ kinds: ['access'] })

  /** A group's room, members or latest message changed; windows and phones re-read the groups, and
   *  open rooms of `groupIds` (every room when absent) re-read their page. */
  notifyBotGroupsChanged(groupIds?: readonly string[]): void {
    this.botChangeNotices.changed({ kinds: ['groups'], ...(groupIds ? { groupIds } : {}) })
  }

  /** A paired server's worker verdicts changed: their bots re-read (all, if a bot can't be read). */
  protected botFederatedWorkersChanged(dispatchIds: readonly string[]): void {
    this.botChatTreeWorkers.drop(dispatchIds)
    this.botItems.workersWritten(dispatchIds)
    const botIds = this.botChatTreeIndex?.ownersOf(dispatchIds) ?? null
    if (botIds?.length !== 0) {
      this.botChangeNotices.changed({ ...(botIds ? { botIds } : {}), kinds: ['workers'] })
    }
  }

  protected botDispatchChanged(dispatchId: string | null, change: DispatchRowChange): void {
    this.botChatTreeWorkers.rowChanged(dispatchId, change)
    this.botItems.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')
    if (change !== 'deleted') {
      this.botItems.dispatchChanged(dispatchId)
    }
    if (this.botChatTreeIndex) {
      this.botChatTreeIndex.dispatchLinkChanged(dispatchId, change)
    } else {
      this.botChangeNotices.changed({ kinds: ['workers'] })
    }
  }
}

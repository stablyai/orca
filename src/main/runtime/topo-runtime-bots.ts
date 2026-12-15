import type { BotSessionHooks } from '../bots/bot-turn-ended'
import { UNSET_BOT_SESSION_HOOKS } from '../bots/bot-session-hooks-unset'
import { join } from 'node:path'
import type { AgentStatusOrchestrationContext } from '../../shared/agent-status/contracts/agent-status-types'
import type { BotAccessRequestWatch } from '../bots/bot-access-request-watch'
import type { ConnectorGitHubInstallations } from '../connector-cloud/connector-github-installations'
import type { TelegramHostService } from '../telegram/telegram-host-service'
<<<<<<< HEAD:src/main/runtime/topo-runtime-bots.ts
import { botItemDispatchHoldsReader } from '../bots/bot-item-dispatch-holds'
import type { LarkHostService } from '../lark/lark-host-service'
=======
import type { InstalledLarkHost, LarkHostService } from '../lark/lark-host-install'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/runtime/orca-runtime-bots.ts
import { BotChangeNotices } from '../bots/bot-change-notices'
import { deleteAutomationsOfBot } from '../bots/bot-automations-removal'
import { syncBotAutomationAgents } from '../bots/bot-automation-agent-sync'
import { BotController } from '../bots/bot-controller'
import * as botLookAroundStore from '../bots/bot-look-around-store'
import { botsRootFolder, localBotHomeFilesystem } from '../bots/bot-home'
import type { RuntimeAutomationUpdateInput } from './integrations/automations/runtime-automation-run-context'
import { createBotVersions } from '../bots/bot-versions'
import { createBotVersionsStore } from '../bots/bot-versions-store'
import { journaledItemsNotice } from '../bots/bot-memory-journal-runtime'
import { botMemoryEditorSave } from '../bots/bot-memory-editor-save'
import { hostSalvageStore } from '../bots/bot-memory-salvage-store'
import type { BotSharePicksStore } from '../bots/sharing/bot-share-picks-store'
import type { BotShareDownloadPolicy } from '../bots/sharing/bot-share-receive'
import type { BotShareService } from '../bots/sharing/bot-share-service'
import { LazyBotShareServices, type BotShareClientSource } from './topo-runtime-bot-shares'
import { runtimeBotWork, type BotWorkRuntime } from '../bots/bot-work-runtime'
import type { WorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { WorkspaceLineage } from '../../shared/worktree/lineage-types'
import { BotsDbWorkerClient } from '../bots/db-worker/bots-db-worker-client'
import { brainStoreFile, type BrainRemote } from '../brain/brain-ops'
import { profileAccountUserId } from '../topo-profiles/profile-account-user-id'
import { getProfileUserDataPath } from '../topo-profiles/profile-storage-paths'
import { TopoRuntimeWithBotTeamShare } from './topo-runtime-bot-team-share'
import { watchBotSettingsChangeSources } from '../bots/bot-settings-change-sources'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import type { BotChatTreeIndex } from '../bots/bot-chat-tree-index'
import { BotChatTreeWorkerCache } from '../bots/bot-chat-tree-worker-cache'
import { pairedBotRosterCache } from '../bots/paired-bot-rosters'
import type { DispatchRowChange } from './orchestration/db/worker-status-notice'
import { runtimeBotItems } from '../bots/runtime-bot-items'
import { runtimeBotWorkerNotices } from '../bots/runtime-bot-worker-notices'
import { botItemOfReport } from '../bots/bot-item-report-fact'
import { botItemOwnerOfMail } from '../bots/bot-item-owner-admission'
import { UnsettledBotSessions } from '../bots/bot-unsettled-sessions'
import * as botProjectSessionContext from '../bots/bot-project-session-context'

export abstract class TopoRuntimeWithBots extends TopoRuntimeWithBotTeamShare {
  /** Set at construction (topod: as its account installs); a profile switch publishes another
   *  active profile while this store lives on. */
  protected servedTopoProfileId: string | null = null

  serveTopoProfile(profileId: string): void {
    this.servedTopoProfileId = profileId
  }
  /** The host's access-request store, once the desktop connector starts it; null on a host without one. */
  botAccessWatch: Pick<BotAccessRequestWatch, 'list' | 'answered' | 'cachedPendingCount'> | null =
    null
  /** The host's GitHub orgs as its connector says them; null on a host without a connector. */
  connectorGitHubInstallations: Pick<ConnectorGitHubInstallations, 'track'> | null = null
  /** Local Telegram host lifecycle manager; lazily initialized once configured or setup starts. */
  telegramHost: TelegramHostService | null = null
  /** Lazily boots telegramHost on demand when setup or a bot action runs. */
  ensureTelegramHost: (() => Promise<TelegramHostService | null>) | null = null
  /** Local Feishu/Lark host lifecycle manager; lazily initialized once a bot has a Lark app or setup starts. */
  larkHost: LarkHostService | null = null
  /** Lazily boots larkHost on demand when setup or an app action runs without any previously configured app. */
  ensureLarkHost: InstalledLarkHost['ensureStarted'] | null = null

  private readonly botWriteListeners = new Set<() => void>()
  private lastProjectBoundBotMcpScopes: botProjectSessionContext.ProjectBoundBotMcpScopesSnapshot | null =
    null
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
        this.syncProjectBoundBotMcpScopesSnapshot()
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
      void syncBotAutomationAgents(this.store?.listAutomations?.() ?? [], bot, (id, agentId) =>
        this.updateAutomation(id, { agentId })
      ).catch((error: unknown) => {
        console.warn("[bots] could not move the bot's automations to its new agent", error)
      }),
    leaveBotGroups: (botId) => this.leaveBotGroups(botId),
    botsRoot: () => botsRootFolder(),
    slackIconsRoot: () => join(getProfileUserDataPath(), 'bot-slack-icons'),
    filesystem: localBotHomeFilesystem,
    accountUserId: () =>
      this.servedTopoProfileId
        ? profileAccountUserId(this.servedTopoProfileId, getProfileUserDataPath())
        : null,
    forgetBot: async (botId) => {
      void this.botSharePicks()
        .then((picks) => picks.forget(botId))
        .catch(() => undefined)
      this.lookAround.forget(botId)
      this.unsettledBotSessions.forget(botId)
      void this.botWork.forgetBot(botId)
      await this.botItems.forgetBot(botId)
      this.bots.memory.removed(botId)
      void this.botVersions.removed(botId).catch(() => undefined)
      void hostSalvageStore()
        .forget(botId)
        .catch(() => undefined)
      await this.forgetSharedBot(botId)
      void (
        this.telegramHost
          ? this.telegramHost.forgetBot(botId)
          : this.ensureTelegramHost?.().then((host) => host?.forgetBot(botId))
      )?.catch(() => undefined)
      void this.larkHost?.forgetBot(botId).catch(() => undefined)
      void this.bots.slackIcons.forget(botId).catch(() => undefined)
    }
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

  /** The desktop app hands in its Topo Cloud client and where shared bots download; the headless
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

  /** Each bot's saved soul, tools and automations, which Settings can put back. */
  readonly botVersions = createBotVersions(createBotVersionsStore(), {
    fs: localBotHomeFilesystem,
    automations: () => this.store?.listAutomations?.() ?? [],
    updateAutomation: (id, updates) => this.updateAutomation(id, updates)
  })

  /** Each bot's looks and Up next, on this host. */
  readonly lookAround = new botLookAroundStore.BotLookAroundStore(
    botLookAroundStore.lookAroundFileIo(() =>
      botLookAroundStore.lookAroundStoreFile(getProfileUserDataPath())
    ),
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
    sendMail: (mail) => this.botSessions.sendItemMail(mail)
  })

  protected override structuredMailReportItem = botItemOfReport(this.botItems)

  /** A toast in each window as a bot's chat starts (or finishes) a worker. */
  private readonly botWorkerNotices = runtimeBotWorkerNotices(this, (notice) =>
    this.emitClientEvent({ type: 'botWorkerNotice', notice })
  )

  /** Called while fields initialize, so an override must not read its own class's fields. Its worker
   *  entry is build output; test runtimes run the same handler in process instead. */
  protected createBotsDbWorkerClient(): BotsDbWorkerClient {
    return new BotsDbWorkerClient()
  }

  private readonly brainStores = new Map<string, BrainRemote>()

  /** The owner's second brain on this host, per profile; its SQL runs in the bots DB worker. */
  brain(): BrainRemote {
    const path = brainStoreFile(getProfileUserDataPath())
    const store = this.brainStores.get(path) ?? this.botsDb.brain(path)
    this.brainStores.set(path, store)
    return store
  }

  protected override structuredMailItemOwner = botItemOwnerOfMail(() => this.bots.list())

  protected readonly botItemDispatchHolds = botItemDispatchHoldsReader(() => this.botItems)

  abstract deleteAutomation(id: string): Promise<{ removed: boolean; id: string }>
  abstract updateAutomation(id: string, updates: RuntimeAutomationUpdateInput): Promise<unknown>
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
  protected readonly stopSettingsChangeSources = watchBotSettingsChangeSources(() =>
    this.botChangeNotices.changed({ kinds: ['settings'] })
  )

  private syncProjectBoundBotMcpScopesSnapshot(): void {
    if (!this.bots.enabled()) {
      this.lastProjectBoundBotMcpScopes = null
      return
    }
    this.lastProjectBoundBotMcpScopes = botProjectSessionContext.snapshotProjectBoundBotMcpScopes(
      this.bots.list(),
      this.store ?? undefined
    )
  }

  /** Project/repo catalog changes can shift a project-bound bot's MCP workspace key and checklist exclusions. */
  notifyProjectBoundBotMcpScopesChanged(): void {
    if (!this.bots.enabled()) {
      this.lastProjectBoundBotMcpScopes = null
      return
    }
    const next = botProjectSessionContext.snapshotProjectBoundBotMcpScopes(
      this.bots.list(),
      this.store ?? undefined
    )
    const { changedBotIds, homeKeysChanged } =
      botProjectSessionContext.diffProjectBoundBotMcpScopes(this.lastProjectBoundBotMcpScopes, next)
    this.lastProjectBoundBotMcpScopes = next
    if (homeKeysChanged) {
      this.notifyMcpServersChanged()
    }
    if (changedBotIds.length > 0) {
      this.botChangeNotices.changed({ botIds: changedBotIds, kinds: ['settings'] })
    }
  }

  /** Something a bot's settings or cards show changed on this host; windows and phones re-read.
   *  Unscoped, every reader re-reads. */
  notifyBotsChanged(scope: BotChangeScope = {}): void {
    this.botChangeNotices.changed(scope)
  }

  /** The agents shared with this computer's account changed. Sent with no bots of its own too: a
   *  phone listing those agents reads the notice. */
  readonly notifySharedBotsChanged = (): void => this.emitBotsChanged({ kinds: ['bot'] })

  private emitBotsChanged(scope: BotChangeScope): void {
    this.notifier?.botsChanged?.(scope)
    this.emitClientEvent({ type: 'botsChanged', ...scope })
  }

  /** This host's waiting access requests changed; windows and phones re-read them. */
  notifyBotAccessRequestsChanged(): void {
    this.botChangeNotices.changed({ kinds: ['access'] })
  }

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
    this.botWorkerNotices.dispatchChanged(dispatchId, change)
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

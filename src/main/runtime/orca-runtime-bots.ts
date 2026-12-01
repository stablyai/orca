import type { BotSessionHooks } from '../bots/bot-turn-ended'
import { botGroupSessionMembershipCurrent } from '../bots/bot-group-session-access'
import type { OrcaRuntimeService } from './orca-runtime'
import { UNSET_BOT_SESSION_HOOKS } from '../bots/bot-session-hooks-unset'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { AgentStatusOrchestrationContext } from '../../shared/agent-status/contracts/agent-status-types'
import type { BotAccessRequestWatch } from '../bots/bot-access-request-watch'
import type { ConnectorGitHubInstallations } from '../connector-cloud/connector-github-installations'
import { BotChangeNotices } from '../bots/bot-change-notices'
import { deleteAutomationsOfBot } from '../bots/bot-automations-removal'
import { syncBotAutomationAgents } from '../bots/bot-automation-agent-sync'
import { BotController } from '../bots/bot-controller'
import {
  BotLookAroundStore,
  lookAroundFileIo,
  lookAroundStoreFile
} from '../bots/bot-look-around-store'
import { botsRootFolder, localBotHomeFilesystem } from '../bots/bot-home'
import { journaledItemsNotice } from '../bots/bot-memory-journal-runtime'
import type { BotSharePicksStore } from '../bots/sharing/bot-share-picks-store'
import type { BotShareDownloadPolicy } from '../bots/sharing/bot-share-receive'
import type { BotShareService } from '../bots/sharing/bot-share-service'
import { LazyBotShareServices, type BotShareClientSource } from './orca-runtime-bot-shares'
import { runtimeBotWork, type BotWorkRuntime } from '../bots/bot-work-runtime'
import type { WorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { botLinkedSkillsFolder } from '../bots/bot-skill-projects'
import type { WorkspaceLineage } from '../../shared/worktree/lineage-types'
import { BotsDbWorkerClient } from '../bots/db-worker/bots-db-worker-client'
import { profileAccountUserId } from '../orca-profiles/profile-account-user-id'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { OrcaRuntimeWithLinearCommands } from './integrations/linear/linear-commands'
import { botStructuredSessionWiring, type WiredBot } from '../bots/bot-structured-session-wiring'
import { botChatJournal } from '../bots/bot-chat-reads'
import type { RuntimeStore } from './construction/runtime-store-contract'
import { watchBotSettingsChangeSources } from '../bots/bot-settings-change-sources'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import type { BotChatTreeIndex } from '../bots/bot-chat-tree-index'
import { BotChatTreeWorkerCache } from '../bots/bot-chat-tree-worker-cache'
import { pairedBotRosterCache } from '../bots/paired-bot-rosters'
import type { DispatchRowChange } from './orchestration/db/worker-status-notice'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import { readHostBotWorkspacePlace } from '../bots/bot-workspace-place'
import { loadedBotGroupHomeFolderIds } from '../bots/bot-group-runtime'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import { backfillInstalledBotBackgroundChats } from '../bots/bot-background-chat-backfill'
import { runtimeBotItems } from '../bots/runtime-bot-items'
import { botItemOfReport } from '../bots/bot-item-report-fact'
import { botItemOwnerOfMail } from '../bots/bot-item-owner-admission'
import { runtimeBotItemTurnRouter } from '../bots/bot-item-turn-router'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'

export abstract class OrcaRuntimeWithBots extends OrcaRuntimeWithLinearCommands {
  /** Set at construction (orcad: as its account installs); a profile switch publishes another
   *  active profile while this store lives on. */
  protected servedOrcaProfileId: string | null = null

  serveOrcaProfile(profileId: string): void {
    this.servedOrcaProfileId = profileId
  }
  /** The host's access-request store, once the desktop connector starts it; null on a host without one. */
  botAccessWatch: Pick<BotAccessRequestWatch, 'list' | 'answered'> | null = null
  /** The host's GitHub orgs as its connector says them; null on a host without a connector. */
  connectorGitHubInstallations: Pick<ConnectorGitHubInstallations, 'track'> | null = null

  private readonly botWriteListeners = new Set<() => void>()

  /** Every bot record save or removal on this host, for its own readers (webhooks, avatars, the
   *  connector's hello); clients hear `botsChanged`. */
  onBotsWritten(listener: () => void): () => void {
    this.botWriteListeners.add(listener)
    return () => this.botWriteListeners.delete(listener)
  }

  readonly bots = new BotController({
    getStore: () => this.store,
    notifyBotsWritten: (catalogChanged) => {
      if (catalogChanged) {
        this.notifyReposChanged()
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
      this.servedOrcaProfileId
        ? profileAccountUserId(this.servedOrcaProfileId, getProfileUserDataPath())
        : null,
    forgetBot: (botId) => {
      void this.botSharePicks()
        .then((picks) => picks.forget(botId))
        .catch(() => undefined)
      this.lookAround.forget(botId)
      void this.botWork.forgetBot(botId)
      this.bots.memory.removed(botId)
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
    () => {
      // A look or tidy-up marks its run's chat as no chat of the bot's.
      this.botChatTreeIndex?.lookAroundChanged()
      this.botChangeNotices.changed({ kinds: ['lookAround', 'chats'] })
    }
  )

  /** Each pane's Dispatch, as worktree ps reads it, for bot Activity. */
  agentOrchestrationByPaneKey(): Record<string, AgentStatusOrchestrationContext> | undefined {
    return this.agentOrchestrationProjection.buildByPaneKey()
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
  private readonly botsDb = new BotsDbWorkerClient()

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

  protected override structuredMailItemOwner = botItemOwnerOfMail(() => this.bots.list())

  /** Routes eligible item comments and item-origin worker reports into item-scoped work turns. */
  readonly botItemTurns = runtimeBotItemTurnRouter(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService, its sole concrete subclass.
    this as unknown as OrcaRuntimeService
  )

  protected override structuredMailRouteTarget = this.botItemTurns.routeTarget

  protected override structuredMailMayRouteTarget = (
    db: Parameters<typeof this.botItemTurns.mayRoute>[0],
    message: Parameters<typeof this.botItemTurns.mayRoute>[1]
  ) => this.botItemTurns.mayRoute(db, message)

  abstract deleteAutomation(id: string): Promise<{ removed: boolean; id: string }>
  abstract updateAutomation(id: string, updates: { agentId: Bot['agent'] }): Promise<unknown>

  protected abstract scrubBotToolSecrets(bot: WiredBot): Promise<void>

  /** A bot session's gate on a queued message; the runtime overrides it. */
  protected assertStructuredQueuedMessageAllowed(_sessionId: string, _messageId: string): void {}

  private readonly wiredBotLookup = createBotLookupIndex(() => this.wiredBots())

  /** The linked-project skills folder every chat of the bot homed at this workspace loads. */
  botLinkedSkillsFolderOfHome(workspaceId: string | null | undefined): string | null {
    const bot = this.wiredBotLookup.byHome(workspaceId)
    // Unlinking every project hides its skills at once, before the folder's links are removed.
    return bot?.skillProjects?.length ? botLinkedSkillsFolder(bot.id) : null
  }

  /** The bots on this host's store, read per call. */
  protected wiredBots(): readonly WiredBot[] {
    return this.store?.getBots?.() ?? []
  }

  /** The structured host's bot side: their sessions' tools and memory, Look around, and the queued-message gate. */
  protected botStructuredSessionHostDeps(store: () => RuntimeStore) {
    return {
      owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
        this.botItems.owedCommentAttachmentUploads(stateDirectory, root),
      ...botStructuredSessionWiring({
        store,
        botsAtInstall: this.store?.getBots?.() ?? [],
        bots: this.bots,
        chats: botChatJournal(),
        work: this.botWork,
        lookAround: this.lookAround,
        requestTurnEnded: (sessionId, turnId, ended) =>
          this.botSessions.turnEnded(sessionId, turnId, ended),
        turnReplied: (sessionId, turnId) => this.botSessions.turnReplied(sessionId, turnId),
        recentChats: (botId, sessionId) => this.botSessions.recentChats(botId, sessionId),
        unansweredQuestionNote: (sessionId, botId, clientMessageId) =>
          this.botSessions.unansweredQuestionNote(sessionId, botId, clientMessageId),
        itemTurnSnapshot: (sessionId, botId) =>
          this.botSessions.itemTurnSnapshot(sessionId, botId),
        botChats: (bot, sessionId) => this.botSessions.chatsOf(bot, sessionId),
        pairedBotRosters: this.pairedBotRosters.read,
        clientName: (installationId) => listeningClients(this, installationId)[0]?.name ?? null,
        scrubToolSecrets: (bot) => this.scrubBotToolSecrets(bot)
      }),
      assertQueuedMessageAllowed: (sessionId: string, messageId: string) =>
        this.assertStructuredQueuedMessageAllowed(sessionId, messageId),
      onMessageAdmitted: (message: AdmittedMessage) => this.onChatMessageAdmitted(message),
      // The read gate's group membership, so published command availability follows it.
      sessionMembershipCurrent: (sessionId: string) =>
        botGroupSessionMembershipCurrent(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService, its sole concrete subclass.
          this as unknown as OrcaRuntimeService,
          sessionId
        )
    }
  }

  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  abstract isWorkspaceNotificationMuted(workspaceId: string): boolean

  readBotWorkspacePlace(
    workspaceId: string,
    executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  ): BotWorkspacePlace {
    return readHostBotWorkspacePlace(this.store, workspaceId, executionHostId, () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService.
      loadedBotGroupHomeFolderIds(this as unknown as OrcaRuntimeService)
    )
  }

  /** A chat's phone attention: muted by its workspace's filters or its bot's switches, with its group room. */
  protected botAttentionDeliveryDeps() {
    const isWorkspaceMuted = (id: string) => this.isWorkspaceNotificationMuted(id)
    type Muted = Parameters<typeof isStructuredAttentionMuted>
    return {
      isMuted: (scope: Muted[1], news: Muted[2]) =>
        isStructuredAttentionMuted(
          { isWorkspaceMuted, bots: () => this.wiredBotLookup.byHomeList(scope.workspaceId) },
          scope,
          news
        ),
      readBotWorkspacePlace: (scope: Muted[1]) =>
        this.readBotWorkspacePlace(scope.workspaceId, scope.executionHostId),
      readBotGroupRoom: (sessionId: string) => this.botSessions.groupRoomOf(sessionId),
      repliesInSlack: (id: string) => !!this.store && sessionRepliesInSlack(this.store, id)
    }
  }

  /** Gives installed bots' older background chats their rows once the chat host is up. */
  protected backfillBotBackgroundChats(): Promise<void> {
    return backfillInstalledBotBackgroundChats(() => this.wiredBots())
  }

  protected abstract leaveBotGroups(botId: string): Promise<void>

  abstract listWorkspaceLineage(): Promise<Record<WorkspaceKey, WorkspaceLineage>>

  abstract showManagedTerminalWorkspace(
    ...args: Parameters<BotWorkRuntime['showManagedTerminalWorkspace']>
  ): ReturnType<BotWorkRuntime['showManagedTerminalWorkspace']>

  /** Debounced `botsChanged` for clients showing a bot; every source of change calls it. */
  protected readonly botChangeNotices = new BotChangeNotices({
    emit: (scope) => {
      this.notifier?.botsChanged?.(scope)
      this.emitClientEvent({ type: 'botsChanged', ...scope })
    },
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

  /** Something a bot's settings or cards show changed on this host; windows and phones re-read.
   *  Unscoped, every reader re-reads. */
  notifyBotsChanged(scope: BotChangeScope = {}): void {
    this.botChangeNotices.changed(scope)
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

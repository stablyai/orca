import { join } from 'node:path'
import { botGitHubOf } from '../../bots/github/bot-github-runtime'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { BotChangeScope } from '#shared/bots/core/bot-change-scope'
import type { BotWorkspacePlace } from '#shared/bots/work/bot-spawned-agent-mute'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { BotAccessRequestWatch } from '../../bots/access/bot-access-request-watch'
import type { BotChangeNotices } from '../../bots/core/bot-change-notices'
import type { WaitCancelRuntime } from '../../bots/automations/bot-wait-cancel'
import type { BotController } from '../../bots/core/bot-controller'
import { UNSET_BOT_SESSION_HOOKS } from '../../bots/chats/bot-session-hooks-unset'
import type { WiredBot } from '../../bots/chats/bot-structured-session-wiring'
import type { BotSessionHooks } from '../../bots/turns/bot-turn-ended'
import type { BotChatTreeIndex } from '../../bots/chat-tree/bot-chat-tree-index'
import { BotChatTreeWorkerCache } from '../../bots/chat-tree/bot-chat-tree-worker-cache'
import { UnsettledBotSessions } from '../../bots/chats/bot-unsettled-sessions'
import { pairedBotRosterCache } from '../../bots/hosts/paired-bot-rosters'
import {
  BotLookAroundStore,
  lookAroundFileIo,
  lookAroundStoreFile
} from '../../bots/look-around/bot-look-around-store'
import { watchBotSettingsChangeSources } from '../../bots/settings/bot-settings-change-sources'
import type { BotShareDownloadPolicy } from '../../bots/sharing/bot-share-receive'
import type { BotShareService } from '../../bots/sharing/bot-share-service'
import type { BotInviteCloudCall } from '../../bots/team-share/bot-invite-email'
import type { BotTeamEveryone } from '../../bots/team-share/bot-team-everyone'
import { BotWorkReports } from '../../bots/team-audit/bot-work-reports'
import { TeamBotReports } from '../../bots/team-audit/team-bot-reports'
import { teamSharingOn } from '../../bots/team-share/team-sharing-switch'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { ConnectorGitHubInstallations } from '../../connector-cloud/connector-github-installations'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type { SlackMirror } from '../../external-conversations/slack-mirror'
import type { IMessageHost } from '../../imessage/imessage-host'
import type { InstalledChatAppHost } from '../../plugins/chat-apps/chat-app-host-install'
import type { InstalledLarkHost, LarkHostService } from '../../lark/lark-host-install'
import type { AdmittedMessage } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { PhoneAccountAccess } from '../../phone-account-access/phone-account-access'
import type {
  InstalledTelegramHost,
  TelegramHostService
} from '../../telegram/telegram-host-install'
import { deferredExternalConversations } from '../construction/deferred-external-conversations'
import { LazyBotShareServices, type BotShareClientSource } from '../orca-runtime-bot-shares'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { QuestionReconciler } from '../orchestration/mailbox/questions/question-reconciler'
import type { QuestionReconcilerInstall } from '../orchestration/mailbox/questions/question-reconciler-install'
import { restoredMailNeedsRunningAgent } from '../orchestration/mailbox/structured-pointer/restored-mail-admission'
import type { RuntimeWorktreeLineageController } from '../workspaces/lineage/runtime-worktree-lineage-controller'
import { AgentQuestionChecks } from './bots/agent-question-checks'
import type { BotWishes } from '../../bots/wishes/bot-wishes'
import { runtimeBotWishes } from '../../bots/wishes/runtime-bot-wishes'
import { BotAnnouncements, type BotChatShareChange } from './bots/bot-announcements'
import { botAttentionRules } from './bots/bot-attention-rules'
import { createBotRecords } from './bots/bot-records'
import { forgetDeletedBot, leaveBotGroups, type BotMessagingHosts } from './bots/bot-removal'
import { BotWorkStores } from './bots/bot-work-stores'
import { BotWorkspaces } from './bots/bot-workspaces'
import { ConnectorCloudLink } from './bots/connector-cloud-link'
import type { RuntimeBots, RuntimeBotsDeps } from './runtime-bots-contract'

export class RuntimeBotsPart implements RuntimeBots, BotMessagingHosts {
  /** Phones opened by sign-in; null on a host without Orca Cloud. */
  phoneAccess: Pick<PhoneAccountAccess, 'renew' | 'phones' | 'teammates'> | null = null
  /** This host's signed-in Orca Cloud calls, set where its connector installs. */
  botCloudAuth: BotInviteCloudCall | null = null
  /** "Everyone on the team"; null on a host without Orca Cloud. */
  botTeamEveryone: Pick<BotTeamEveryone, 'view' | 'set' | 'offers' | 'answered'> | null = null
  /** The host's access requests; null on a host without a connector. */
  botAccessWatch: Pick<BotAccessRequestWatch, 'list' | 'answered'> | null = null
  /** The host's GitHub orgs as its connector says them; null on a host without a connector. */
  connectorGitHubInstallations: Pick<
    ConnectorGitHubInstallations,
    'track' | 'ids' | 'firstAnswer' | 'appUser' | 'latest'
  > | null = null
  /** Null until Telegram is configured or its setup starts. */
  telegramHost: TelegramHostService | null = null
  telegramHostLifecycle: Omit<InstalledTelegramHost, 'stop'> | null = null
  /** Null until a bot has a Lark app or its setup starts. */
  larkHost: LarkHostService | null = null
  larkHostLifecycle: Omit<InstalledLarkHost, 'stop'> | null = null
  imessageHost: IMessageHost | null = null
  /** Accounts of chat app plugins; null where no connector is installed. */
  chatAppHostLifecycle: InstalledChatAppHost | null = null

  readonly records: BotController
  /** What a team's audit log is told of who has its bots. */
  readonly teamBotReports = new TeamBotReports({
    file: () => join(getProfileUserDataPath(), 'team-bot-reports.json'),
    on: () => teamSharingOn() && isBotLevelsReleased(),
    cloud: () => this.getConnectorCloud()
  })
  /** What else of a team's bot its audit log is told. */
  readonly workReports: BotWorkReports
  readonly unsettledBotSessions = new UnsettledBotSessions()
  readonly lookAround: BotLookAroundStore
  readonly pairedBotRosters: RuntimeBots['pairedBotRosters']
  readonly botWork: RuntimeBots['botWork']
  readonly botItems: RuntimeBots['botItems']
  readonly botItemDispatchHolds: RuntimeBots['botItemDispatchHolds']
  readonly botWishes: BotWishes
  readonly botChangeNotices: BotChangeNotices
  readonly botChatTreeWorkers = new BotChatTreeWorkerCache()
  readonly botGroupHomeIds: RuntimeBots['botGroupHomeIds']
  readonly externalConversations: RuntimeBots['externalConversations']
  /** A bot thread in this chat is no longer new: the owner opened the chat, or a run owns it. */
  readonly markBotThreadSeen: RuntimeBots['externalConversations']['threadSeen']
  /** Null until the bot subsystems install it. */
  botChatTreeIndex: BotChatTreeIndex | null = null

  private botSessionHooks: BotSessionHooks = UNSET_BOT_SESSION_HOOKS
  /** A profile switch publishes another active profile while this store lives on. */
  private servedOrcaProfileId: string | null
  private readonly shareHostKeyListeners = new Set<() => void>()
  private readonly announcements: BotAnnouncements
  private readonly shareServices: LazyBotShareServices
  private readonly work: BotWorkStores
  private readonly workspaces: BotWorkspaces
  private readonly connectorCloud: ConnectorCloudLink
  private readonly questions: AgentQuestionChecks

  constructor(private readonly deps: RuntimeBotsDeps) {
    const { host, orchestration, catalog, commands } = deps
    const botSessions = () => this.botSessionHooks
    this.servedOrcaProfileId = host.inputs.servedOrcaProfileId
    this.records = createBotRecords(deps, {
      written: (catalogChanged) => {
        this.botChatTreeIndex?.botCatalogChanged()
        this.announcements.written(catalogChanged)
      },
      leaveGroups: (...args) => leaveBotGroups(deps, ...args),
      forget: (botId) => this.forgetBot(botId),
      forgetLogins: async (botId) => {
        await botGitHubOf(this).disconnect(botId)
        await this.chatAppHostLifecycle?.forgetBot(botId)
      },
      servedProfileId: () => this.servedOrcaProfileId,
      teamBotReports: this.teamBotReports
    })
    this.announcements = new BotAnnouncements(deps, this.records, () =>
      this.botItems.needsYouCounts(Date.now())
    )
    this.botChangeNotices = this.announcements.notices
    this.shareServices = new LazyBotShareServices({
      listAutomations: () => host.store?.listAutomations() ?? [],
      listRepos: () => catalog.listRepos()
    })
    this.lookAround = new BotLookAroundStore(
      lookAroundFileIo(() => lookAroundStoreFile(getProfileUserDataPath())),
      (runSessions) => {
        // A look or tidy-up marks its run's chat as no chat of the bot's.
        this.botChatTreeIndex?.lookAroundChanged(runSessions)
        this.notifyBotsChanged({ kinds: ['lookAround', 'chats'] })
      }
    )
    this.pairedBotRosters = pairedBotRosterCache(orchestration)
    this.work = new BotWorkStores(deps, this.records, botSessions, this.notifyBotsChanged)
    this.botWork = this.work.botWork
    this.botItems = this.work.botItems
    this.botItemDispatchHolds = this.work.dispatchHolds
    this.workReports = new BotWorkReports(async (sessionId) => {
      const { runningTurnOf } = await import('../../bots/turns/bot-turn-for')
      return runningTurnOf(host.service, sessionId)
    }, this.records)
    this.botWishes = runtimeBotWishes(
      host.service,
      this.records,
      (botId) => this.notifyBotsChanged({ botIds: [botId], kinds: ['access'] }),
      this.workReports.wishDecided
    )
    // Every window's and phone's settings rows re-read on what changes them from outside their settings.
    watchBotSettingsChangeSources((botId) =>
      this.notifyBotsChanged({ kinds: ['settings'], ...(botId ? { botIds: [botId] } : {}) })
    )
    this.workspaces = new BotWorkspaces(deps, this.records, () => this.botChatTreeIndex)
    this.botGroupHomeIds = this.workspaces.groupHomeIds
    this.connectorCloud = new ConnectorCloudLink(
      () => commands().automationController,
      async () => (await this.connectorGitHubInstallations?.latest()) ?? null
    )
    this.questions = new AgentQuestionChecks(deps)
    this.externalConversations = deferredExternalConversations(host.store, host.service)
    this.markBotThreadSeen = this.externalConversations.threadSeen
  }

  // Changes to a bot, and who hears of them

  readonly notifyBotsChanged = (scope: BotChangeScope = {}): void =>
    this.botChangeNotices.changed(scope)

  /** Connector settings can change before this host has any bots. */
  readonly notifyConnectorStatusChanged = (): void => this.botChangeNotices.connectorStatusChanged()

  readonly notifySharedBotsChanged = (): void => this.announcements.emit({ kinds: ['bot'] })

  readonly notifyBotAccessRequestsChanged = (): void =>
    this.notifyBotsChanged({ kinds: ['access'] })

  /** A group's room, members or latest message changed; absent `groupIds` means every room. */
  notifyBotGroupsChanged(groupIds?: readonly string[]): void {
    this.notifyBotsChanged({ kinds: ['groups'], ...(groupIds ? { groupIds } : {}) })
  }

  notifyProjectBoundBotMcpScopesChanged(): void {
    this.announcements.projectBoundMcpScopes.changed()
  }

  /** Every save or removal of a bot, for this host's own readers; clients hear `botsChanged`. */
  onBotsWritten(listener: () => void): () => void {
    return this.announcements.onWritten(listener)
  }

  onChatSharesChanged(listener: (change: BotChatShareChange) => void): () => void {
    return this.announcements.onChatSharesChanged(listener)
  }

  readonly chatSharesChanged = (change: BotChatShareChange): void =>
    this.announcements.chatSharesChanged(change)

  agentListChangedBotIds(paneKeys: ReadonlySet<string> | null): string[] | undefined {
    return this.workspaces.botsShownIn(paneKeys)
  }

  /** Progress notes only touch active Dispatches, never lineage or settled workers. */
  announceBotWorkerProgress(dispatchId: string): void {
    const owners = this.botChatTreeIndex?.knownDispatchOwners(dispatchId)
    if (owners?.size !== 0) {
      this.notifyBotsChanged({ ...(owners ? { botIds: [...owners] } : {}), kinds: ['workers'] })
    }
  }

  private forgetBot(botId: string): Promise<void> {
    return forgetDeletedBot(
      this.deps,
      {
        bots: this.records,
        shares: this.shareServices,
        lookAround: this.lookAround,
        unsettledSessions: this.unsettledBotSessions,
        work: this.work,
        wishes: this.botWishes,
        messaging: this
      },
      botId
    )
  }

  // Whose workspace, whose work

  wiredBots(): readonly WiredBot[] {
    return this.workspaces.wiredBots()
  }

  botOfWorkspace(worktreeId: string): string | null {
    return this.workspaces.botOf(worktreeId)
  }

  readBotWorkspacePlace(
    workspaceId: string,
    executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  ): BotWorkspacePlace {
    return this.workspaces.placeOf(workspaceId, executionHostId)
  }

  /** The linked-project skills folder every chat of the bot homed at this workspace loads. */
  botLinkedSkillsFolderOfHome(workspaceId: string | null | undefined): string | null {
    return this.workspaces.linkedSkillsFolder(workspaceId)
  }

  botAttentionDeliveryDeps(): ReturnType<RuntimeBots['botAttentionDeliveryDeps']> {
    return botAttentionRules(
      this.deps,
      this.workspaces,
      () => this.botSessionHooks,
      (attentionKey, sessionId, turnId) =>
        this.work.botItems.recordAskedOwnerCoverage(attentionKey, sessionId, turnId)
    )
  }

  agentOrchestrationByPaneKey(): Record<string, AgentStatusOrchestrationContext> | undefined {
    return this.deps.agents.agentProjections.orchestrationReply.current()
  }

  /** Durable bot ownership of an actor running in `workspaceId`, for paired-server creates. */
  resolveActorBotOwner(
    workspaceId: string,
    callerAgentSessionId?: string
  ): ReturnType<RuntimeWorktreeLineageController['resolveActorBotOwner']> {
    return this.deps
      .projects()
      .worktreeLineage.resolveActorBotOwner(workspaceId, callerAgentSessionId)
  }

  // Bot chats

  get botSessions(): BotSessionHooks {
    return this.botSessionHooks
  }

  setBotSessions(hooks: BotSessionHooks): void {
    this.botSessionHooks = hooks
    this.work.catchUp()
    void this.botWishes.tellOwed()
  }

  setBotChatTree(index: BotChatTreeIndex): void {
    this.botChatTreeIndex = index
  }

  async scrubBotToolSecrets(bot: Bot, agent?: BotAgent) {
    const { scrubBotToolSecrets: scrub } = await import('../rpc/methods/bots/tools/bots-tools')
    return scrub(this.deps.host.service, bot, agent)
  }

  redriveVerifiedGroupMail(sessionId: string, handles: ReadonlySet<string>): void {
    const restored: string[] = []
    const mail = this.deps.mail()
    const delivery = mail.orchestrationStructuredMailboxPointerDelivery
    for (const handle of handles) {
      // An active pass owns its admission slot until all its queued reruns settle.
      if (restoredMailNeedsRunningAgent(handle) && !delivery.handingOver(handle)) {
        restored.push(handle)
      } else if (mail.resolveStructuredMailboxTarget(handle)?.sessionId === sessionId) {
        void delivery.deliverRestoredForHandle(handle)
      }
    }
    if (restored.length) {
      mail.restoredMailRedrive.start(restored)
    }
  }

  // Questions between agents

  get questionReconciler(): QuestionReconciler | null {
    return this.questions.current()
  }

  holdQuestionSession(sessionId: string): () => void {
    return this.questions.holdSession(sessionId)
  }

  startQuestionReconciler(
    db: OrchestrationDb,
    notices: QuestionReconcilerInstall['notices']
  ): void {
    this.questions.start(db, notices)
  }

  // Outside conversations and Orca Cloud

  /** The connector seam; null (no store) refuses every connector call. */
  getExternalConversationSeam(): ExternalConversationSeam | null {
    return this.externalConversations.current()
  }

  /** Posts the owner's Orca-typed messages to their bot chats' Slack threads; null without a store. */
  getSlackMirror(): SlackMirror | null {
    return this.externalConversations.slackMirror()
  }

  onChatMessageAdmitted(message: AdmittedMessage): void {
    this.externalConversations.current()?.messageAdmitted(message)
  }

  /** A bot's new thread shows in its Activity without waiting for an agent to start. */
  onConversationLinked(): void {
    this.notifyBotsChanged({ kinds: ['threads'] })
  }

  /** A Slack conversation link was dropped or reassigned: retire open Slack cards by original cycle. */
  onConversationUnlinked(dropped: { source: string; externalId: string; botId?: string }): void {
    this.botItems.eachCardDrain((drain) => void drain.onUnlinked(dropped))
  }

  /** Null in `orca serve` and in builds without cloud auth. */
  getConnectorCloud(): ConnectorCloud | null {
    return this.connectorCloud.current()
  }

  setConnectorCloud(cloud: ConnectorCloud | null): void {
    this.connectorCloud.connect(cloud)
  }

  serveOrcaProfile(profileId: string): void {
    if (this.servedOrcaProfileId && this.servedOrcaProfileId !== profileId) {
      this.botItems.eachCardDrain((drain) => drain.resetForSwitch())
    }
    this.servedOrcaProfileId = profileId
  }

  // Sharing bots

  /** The headless runtime has no client to hand in. */
  setBotShareClient(client: BotShareClientSource, download: BotShareDownloadPolicy): void {
    this.shareServices.setClient(client, download)
  }

  botShares(): Promise<BotShareService> {
    return this.shareServices.service()
  }

  /** Held messages can be sealed once the RPC server has loaded its pairing key. */
  onBotShareHostKeyReady(listener: () => void): () => void {
    this.shareHostKeyListeners.add(listener)
    return () => this.shareHostKeyListeners.delete(listener)
  }

  notifyBotShareHostKeyReady(): void {
    for (const listener of this.shareHostKeyListeners) {
      listener()
    }
  }

  /** Before the scheduler binds, no run can race a removal. */
  inAutomationLane: WaitCancelRuntime['parts']['bots']['inAutomationLane'] = (
    _automationId,
    operation
  ) => operation()
}

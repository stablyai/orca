import type { SessionEnvLaunch } from './agent-session/launch/structured-session-env-resolver'
import { botBudgetSessionSources } from './bot-budget-session-sources'
import type { OrchestrationDb } from './orchestration/db/orchestration-db'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentJournalBotUsageOwner } from '../../shared/agent-session/journal/agent-journal-bot-usage-owner'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../shared/agent-session/lifecycle/agent-session-record'
import { resolveStructuredWorkerIdentityForSession } from './orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { RestoredMailRedrive } from './orchestration/mailbox/notifications/restored-mail-redrive'
import { restoredMailNeedsRunningAgent } from './orchestration/mailbox/structured-pointer/restored-mail-admission'
import { botGroupSessionMembershipCurrent } from '../bots/groups/bot-group-session-access'
import type { BotAgent } from '../../shared/bot-types'
import { createChatOrcaSessionIdResolver } from './orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from './orca-runtime'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { botLinkedSkillsFolder } from '../bots/skills/bot-skill-projects'
import { mergeBotEffectiveSkillRepoIds } from '../bots/workspaces/bot-project-runtime-env'
import type { botStructuredSessionWiring, WiredBot } from '../bots/bot-structured-session-wiring'
import { botChatJournal } from '../bots/chats/bot-chat-reads'
import { noteBotPermissionPicked } from '../bots/workspaces/bot-home-permission-sync'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import { isOwnerWorkSession } from '../bots/team-share/work-person'
import { readHostBotWorkspacePlace } from '../bots/workspaces/bot-workspace-place'
import {
  loadedBotGroupHomeFolderIds,
  loadedBotGroupMemberBotId
} from '../bots/groups/bot-group-runtime-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/work/bot-spawned-agent-mute'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'
import { OrcaRuntimeWithBots } from './orca-runtime-bots'

/** The bot side of the structured chat host and phone attention, layered on the bots it reads. */
export abstract class OrcaRuntimeWithBotSessionHost extends OrcaRuntimeWithBots {
  abstract getExistingOrchestrationDbForReceipts(): OrchestrationDb | null

  protected abstract scrubBotToolSecrets(bot: WiredBot, agent?: BotAgent): Promise<void>

  protected abstract readonly restoredMailRedrive: RestoredMailRedrive
  protected abstract orchestrationDbPath(): string

  redriveVerifiedGroupMail(sessionId: string, handles: ReadonlySet<string>): void {
    const restored: string[] = []
    const delivery = this.orchestrationStructuredMailboxPointerDelivery
    for (const handle of handles) {
      // An active pass owns its admission slot until all its queued reruns settle.
      if (restoredMailNeedsRunningAgent(handle) && !delivery.handingOver(handle)) {
        restored.push(handle)
      } else if (this.resolveStructuredMailboxTarget(handle)?.sessionId === sessionId) {
        void delivery.deliverRestoredForHandle(handle)
      }
    }
    if (restored.length) {
      this.restoredMailRedrive.start(restored)
    }
  }

  /** A bot session's gate on a queued message; the runtime overrides it. */
  protected assertStructuredQueuedMessageAllowed(_sessionId: string, _messageId: string): void {}

  private readonly wiredBotLookup = createBotLookupIndex(() => this.wiredBots())

  /** The linked-project skills folder every chat of the bot homed at this workspace loads. */
  botLinkedSkillsFolderOfHome(workspaceId: string | null | undefined): string | null {
    const bot = this.wiredBotLookup.byHome(workspaceId)
    if (!bot) {
      return null
    }
    const effective = this.store
      ? mergeBotEffectiveSkillRepoIds(bot, this.store)
      : (bot.skillProjects ?? [])
    // Unlinking every project hides its skills at once, before the folder's links are removed.
    return effective.length > 0 ? botLinkedSkillsFolder(bot.id) : null
  }

  /** The bots on this host's store, read per call. */
  protected wiredBots(): readonly WiredBot[] {
    return this.store?.getBots?.() ?? []
  }

  /** The structured host's bot side: their sessions' tools and memory, Look around, and the queued-message gate.
   *  The lazily loaded host bootstrap passes `wire`, keeping the bot wiring off the boot bundle. */
  protected botStructuredSessionHostDeps(
    store: () => RuntimeStore,
    wire: typeof botStructuredSessionWiring
  ) {
    const botDeps = wire({
      store,
      botsAtInstall: this.store?.getBots?.() ?? [],
      bots: this.bots,
      rootOfSession: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
      chats: botChatJournal(),
      work: this.botWork,
      lookAround: this.lookAround,
      requestTurnEnded: (sessionId, turnId, ended) =>
        this.botSessions.turnEnded(sessionId, turnId, ended),
      turnReplied: (sessionId, turnId, placed) =>
        this.botSessions.turnReplied(sessionId, turnId, placed),
      recentChats: (botId, sessionId) => this.botSessions.recentChats(botId, sessionId),
      unansweredQuestionNote: (...args) => this.botSessions.unansweredQuestionNote(...args),
      botChats: (bot, sessionId) => this.botSessions.chatsOf(bot, sessionId),
      pairedBotRosters: this.pairedBotRosters.read,
      clientName: (installationId) => listeningClients(this, installationId)[0]?.name ?? null,
      scrubToolSecrets: (bot, agent) => this.scrubBotToolSecrets(bot, agent),
      imessageBotId: () => this.imessageHost?.connectedBotId() ?? null,
      orchestrationDb: () => this.getExistingOrchestrationDbForReceipts()
    })
    return {
      owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
        this.botItems.owedCommentAttachmentUploads(stateDirectory, root),
      ...botDeps,
      resolveSessionEnv: async (record: AgentSessionRecord, launch?: SessionEnvLaunch) => {
        if (
          botDeps.isBotHome(record.location.workspaceId) ||
          botDeps.readOnlySession(record.sessionId)
        ) {
          return botDeps.resolveSessionEnv(record, launch)
        }
        const { resolveChatProjectEnv } =
          await import('./agent-session/environment/chat-project-env')
        return resolveChatProjectEnv(record, store(), this.botGroupHomeIds, {
          read: () => this.getExistingOrchestrationDbForReceipts(),
          path: () => this.orchestrationDbPath()
        })
      },
      assertQueuedMessageAllowed: (sessionId: string, messageId: string) =>
        this.assertStructuredQueuedMessageAllowed(sessionId, messageId),
      captureBotUsageOwner: (
        sessionId: string,
        foundingLocation?: AgentSessionExecutionLocation,
        foundingRecord?: AgentSessionRecord
      ): AgentJournalBotUsageOwner | null => {
        if (this.wiredBots().length === 0) {
          return null
        }
        const db = this.getExistingOrchestrationDbForReceipts()
        const store = getStructuredAgentSessionHost()?.deps.store
        const record = store?.getRecord(sessionId) ?? foundingRecord
        const unmeteredSources = botBudgetSessionSources(
          sessionId,
          (id) => (id === sessionId ? record : store?.getRecord(id)),
          db,
          (nativeId) => store?.providerAliasOwner(nativeId) ?? null,
          (id, source) =>
            this.lookAround.botOfLook(id) ??
            this.lookAround.botOfTidyUp(id) ??
            this.wiredBotLookup.byHome(source?.location.workspaceId)?.id ??
            null
        )
        const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
        if (worker) {
          const dispatchId =
            db?.getWorkerTerminalResourceByHandle(worker.handle)?.owner_dispatch_id ??
            db?.getLatestDispatchForTerminal(worker.handle, worker.paneKey)?.id
          return {
            kind: 'unknown',
            reason: 'worker',
            unmeteredSources,
            ...(dispatchId ? { dispatchId } : {})
          }
        }
        const location = record?.location ?? foundingLocation
        if (!location) {
          return { kind: 'unknown', reason: 'unavailable', unmeteredSources }
        }
        const maintenanceBot =
          this.lookAround.botOfLook(sessionId) ?? this.lookAround.botOfTidyUp(sessionId)
        const inheritedOwner = record?.forkedFrom?.botUsageOwner
        const inheritedBot = inheritedOwner?.kind === 'bot' ? inheritedOwner : null
        const bot = maintenanceBot
          ? this.wiredBotLookup.byId(maintenanceBot)
          : this.wiredBotLookup.byHome(location.workspaceId)
        if (inheritedBot && (!bot || inheritedBot.botId === bot.id)) {
          return {
            kind: 'bot',
            botId: inheritedBot.botId,
            chatSessionId: sessionId,
            unmeteredSources
          }
        }
        return bot
          ? { kind: 'bot', botId: bot.id, chatSessionId: sessionId, unmeteredSources }
          : { kind: 'unknown', reason: 'lineage', unmeteredSources }
      },
      restartContinued: () => this.structuredAgentSessionLaunchContinuation.done,
      onMessageAdmitted: (message: AdmittedMessage) => this.onChatMessageAdmitted(message),
      onPermissionPicked: (sessionId: string, callerKey: string) =>
        noteBotPermissionPicked(this.bots, sessionId, callerKey, (id) =>
          loadedBotGroupMemberBotId(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService, its sole concrete subclass.
            this as unknown as OrcaRuntimeService,
            id
          )
        ),
      teammateListsChat: (sessionId: string, workspaceId: string) =>
        this.teammateListsChat(sessionId, workspaceId),
      // The read gate's group membership, so published command availability follows it.
      sessionMembershipCurrent: (sessionId: string) =>
        botGroupSessionMembershipCurrent(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService, its sole concrete subclass.
          this as unknown as OrcaRuntimeService,
          sessionId
        )
    }
  }

  abstract readonly structuredAgentSessionLaunchContinuation: { done: Promise<unknown> }

  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  abstract isWorkspaceNotificationMuted(workspaceId: string): boolean

  private readonly botGroupHomeIds = () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as OrcaRuntimeService.
    loadedBotGroupHomeFolderIds(this as unknown as OrcaRuntimeService)

  readBotWorkspacePlace(
    workspaceId: string,
    executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  ): BotWorkspacePlace {
    return readHostBotWorkspacePlace(this.store, workspaceId, executionHostId, this.botGroupHomeIds)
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
      isBotHome: (workspaceId: string) =>
        this.wiredBotLookup.byHome(physicalWorkspaceOf(workspaceId)) !== null,
      isOwnerSession: (sessionId: string) => isOwnerWorkSession(this, sessionId),
      repliesInSlack: (id: string) => !!this.store && sessionRepliesInSlack(this.store, id),
      reconcileQuestion: (scope: Muted[1], sessionId: string, questionId: string | null) =>
        this.mobileNotifications.reconcileStructuredQuestionAttention(scope, sessionId, questionId)
    }
  }
}

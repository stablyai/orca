import type { RestoredMailRedrive } from './orchestration/mailbox/notifications/restored-mail-redrive'
import { restoredMailNeedsRunningAgent } from './orchestration/mailbox/structured-pointer/restored-mail-admission'
import { botGroupSessionMembershipCurrent } from '../bots/bot-group-session-access'
import type { BotAgent } from '../../shared/bot-types'
import { createChatTopoSessionIdResolver } from './orchestration/addressing/session-lineage/canonical-topo-session-id'
import type { TopoRuntimeService } from './topo-runtime'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { botLinkedSkillsFolder } from '../bots/bot-skill-projects'
import { mergeBotEffectiveSkillRepoIds } from '../bots/bot-project-runtime-env'
import type { botStructuredSessionWiring, WiredBot } from '../bots/bot-structured-session-wiring'
import { botChatJournal } from '../bots/bot-chat-reads'
import { noteBotHomePermissionPicked } from '../bots/bot-home-permission-sync'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import { readHostBotWorkspacePlace } from '../bots/bot-workspace-place'
import { loadedBotGroupHomeFolderIds } from '../bots/bot-group-runtime-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'
import { TopoRuntimeWithBots } from './topo-runtime-bots'
import { botOfSession } from '../bots/bot-session-tabs'
import type { BotVersionAuthor } from '../../shared/bots/bot-versions'

/** The bot side of the structured chat host and phone attention, layered on the bots it reads. */
export abstract class TopoRuntimeWithBotSessionHost extends TopoRuntimeWithBots {
  protected abstract scrubBotToolSecrets(bot: WiredBot, agent?: BotAgent): Promise<void>

  protected abstract readonly restoredMailRedrive: RestoredMailRedrive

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

  private observeBotVersions(sessionId: string, by: BotVersionAuthor): void {
    const bot = botOfSession(this.bots, sessionId)
    if (bot) {
      void this.botVersions.observe(bot, by)
    }
  }

  /** The structured host's bot side: their sessions' tools and memory, Look around, and the queued-message gate.
   *  The lazily loaded host bootstrap passes `wire`, keeping the bot wiring off the boot bundle. */
  protected botStructuredSessionHostDeps(
    store: () => RuntimeStore,
    wire: typeof botStructuredSessionWiring
  ) {
    return {
      owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
        this.botItems.owedCommentAttachmentUploads(stateDirectory, root),
      ...wire({
        store,
        botsAtInstall: this.store?.getBots?.() ?? [],
        bots: this.bots,
        rootOfSession: (sessionId) => createChatTopoSessionIdResolver()(sessionId),
        chats: botChatJournal(),
        work: {
          turnNote: (...args) => this.botWork.turnNote(...args),
          turnEnded: (sessionId) => this.botWork.turnEnded(sessionId),
          // What changed since its last turn is saved first, so its own changes are told apart.
          handedOver: (sessionId, message) => {
            this.observeBotVersions(sessionId, { kind: 'outside' })
            this.botWork.handedOver(sessionId, message)
          }
        },
        lookAround: this.lookAround,
        requestTurnEnded: (sessionId, turnId, ended) => {
          this.observeBotVersions(sessionId, { kind: 'chat', sessionId })
          this.botSessions.turnEnded(sessionId, turnId, ended)
        },
        turnReplied: (sessionId, turnId) => this.botSessions.turnReplied(sessionId, turnId),
        recentChats: (botId, sessionId) => this.botSessions.recentChats(botId, sessionId),
        unansweredQuestionNote: (...args) => this.botSessions.unansweredQuestionNote(...args),
        botChats: (bot, sessionId) => this.botSessions.chatsOf(bot, sessionId),
        pairedBotRosters: this.pairedBotRosters.read,
        clientName: (installationId) => listeningClients(this, installationId)[0]?.name ?? null,
        scrubToolSecrets: (bot, agent) => this.scrubBotToolSecrets(bot, agent)
      }),
      assertQueuedMessageAllowed: (sessionId: string, messageId: string) =>
        this.assertStructuredQueuedMessageAllowed(sessionId, messageId),
      onMessageAdmitted: (message: AdmittedMessage) => this.onChatMessageAdmitted(message),
      onPermissionPicked: (sessionId: string, callerKey: string) =>
        noteBotHomePermissionPicked(this.bots, sessionId, callerKey),
      teammateListsChat: (sessionId: string, workspaceId: string) =>
        this.teammateListsChat(sessionId, workspaceId),
      // The read gate's group membership, so published command availability follows it.
      sessionMembershipCurrent: (sessionId: string) =>
        botGroupSessionMembershipCurrent(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as TopoRuntimeService, its sole concrete subclass.
          this as unknown as TopoRuntimeService,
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this abstract base is only ever instantiated as TopoRuntimeService.
      loadedBotGroupHomeFolderIds(this as unknown as TopoRuntimeService)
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
      isBotHome: (workspaceId: string) =>
        this.wiredBotLookup.byHome(physicalWorkspaceOf(workspaceId)) !== null,
      repliesInSlack: (id: string) => !!this.store && sessionRepliesInSlack(this.store, id)
    }
  }
}

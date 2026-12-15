import { botGroupSessionMembershipCurrent } from '../bots/bot-group-session-access'
import type { BotAgent } from '../../shared/bot-types'
import { createChatOrcaSessionIdResolver } from './orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from './orca-runtime'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { botLinkedSkillsFolder } from '../bots/bot-skill-projects'
import { mergeBotEffectiveSkillRepoIds } from '../bots/bot-project-runtime-env'
import { botStructuredSessionWiring, type WiredBot } from '../bots/bot-structured-session-wiring'
import { botChatJournal } from '../bots/bot-chat-reads'
import { noteBotHomePermissionPicked } from '../bots/bot-home-permission-sync'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import { readHostBotWorkspacePlace } from '../bots/bot-workspace-place'
import { loadedBotGroupHomeFolderIds } from '../bots/bot-group-runtime'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'
import { OrcaRuntimeWithBots } from './orca-runtime-bots'

import { botSessionAccountId, type BotAccountSettings } from '../bots/bot-session-account'
import { getManagedDataAccountService } from '../managed-data-accounts/service'
import type { BotAccountProvider } from '../../shared/bots/bot-accounts'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'

/** The bot side of the structured chat host and phone attention, layered on the bots it reads. */
export abstract class OrcaRuntimeWithBotSessionHost extends OrcaRuntimeWithBots {
  protected abstract scrubBotToolSecrets(bot: WiredBot, agent?: BotAgent): Promise<void>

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

  /** The saved accounts on this computer a bot may be given. */
  savedBotAccounts(): BotAccountSettings {
    let openCodeAccountIds: string[] = []
    try {
      openCodeAccountIds = getManagedDataAccountService()
        .list('opencode')
        .accounts.map((account) => account.id)
    } catch {
      // An unreadable store offers no account; its bots follow the computer's selection.
    }
    return { ...this.store?.getSettings(), openCodeAccountIds }
  }

  /** The saved `provider` account a session in `workspaceId` keeps because it works for a bot with
   *  its own; null follows this computer's selection. */
  botSessionAccountId(
    provider: BotAccountProvider,
    workspaceId: string | null | undefined
  ): string | null {
    const store = this.store
    if (!store) {
      return null
    }
    return botSessionAccountId(
      {
        bots: () => this.wiredBots(),
        lineage: () => store.getAllWorkspaceLineage?.() ?? {},
        settings: () => this.savedBotAccounts()
      },
      provider,
      workspaceId
    )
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
        rootOfSession: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
        chats: botChatJournal(),
        work: this.botWork,
        lookAround: this.lookAround,
        requestTurnEnded: (sessionId, turnId, ended) =>
          this.botSessions.turnEnded(sessionId, turnId, ended),
        turnReplied: (sessionId, turnId) => this.botSessions.turnReplied(sessionId, turnId),
        recentChats: (botId, sessionId) => this.botSessions.recentChats(botId, sessionId),
        unansweredQuestionNote: (...args) => this.botSessions.unansweredQuestionNote(...args),
        botChats: (bot, sessionId) => this.botSessions.chatsOf(bot, sessionId),
        pairedBotRosters: this.pairedBotRosters.read,
        clientName: (installationId) => listeningClients(this, installationId)[0]?.name ?? null,
        scrubToolSecrets: (bot, agent) => this.scrubBotToolSecrets(bot, agent)
      }),
      resolveSessionAccountId: (record: AgentSessionRecord, provider: BotAccountProvider) =>
        // A bot's own account is the host's to use: a WSL chat keeps its distro's selection.
        record.location.wslDistro
          ? null
          : this.botSessionAccountId(provider, record.location.workspaceId),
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
      isBotHome: (workspaceId: string) =>
        this.wiredBotLookup.byHome(physicalWorkspaceOf(workspaceId)) !== null,
      repliesInSlack: (id: string) => !!this.store && sessionRepliesInSlack(this.store, id)
    }
  }
}

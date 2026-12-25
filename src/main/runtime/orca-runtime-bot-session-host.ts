import { WORKSPACE_WORKER } from '../../shared/bots/bot-group'
import { WORKSPACE_SESSION } from './orchestration/db/bot-groups/bot-group-workspace'
import {
  recordWorkspaceExitProof,
  recordWorkspaceLaunchEntity,
  recordWorkspaceProcessHandle
} from './orchestration/db/bot-groups/bot-group-workspace-stops'
import { readOsProcessIdentity } from '../bots/workspace-stop-proof'
import { workspaceLaunch, workspaceExecution } from '../bots/bot-workspace-execution'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { SessionEnvLaunch } from './agent-session/launch/structured-session-env-resolver'
import type { RestoredMailRedrive } from './orchestration/mailbox/notifications/restored-mail-redrive'
import { restoredMailNeedsRunningAgent } from './orchestration/mailbox/structured-pointer/restored-mail-admission'
import { botGroupSessionMembershipCurrent } from '../bots/bot-group-session-access'
import type { BotAgent } from '../../shared/bot-types'
import { createChatOrcaSessionIdResolver } from './orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from './orca-runtime'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { botLinkedSkillsFolder } from '../bots/bot-skill-projects'
import { mergeBotEffectiveSkillRepoIds } from '../bots/bot-project-runtime-env'
import type { botStructuredSessionWiring, WiredBot } from '../bots/bot-structured-session-wiring'
import { botChatJournal } from '../bots/bot-chat-reads'
import { noteBotPermissionPicked } from '../bots/bot-home-permission-sync'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isStructuredAttentionMuted } from './agent-session/lifecycle/structured-agent-session-mobile-attention'
import { isOwnerWorkSession } from '../bots/team-share/work-person'
import { readHostBotWorkspacePlace } from '../bots/bot-workspace-place'
import {
  loadedBotGroupHomeFolderIds,
  loadedBotGroupMemberBotId
} from '../bots/bot-group-runtime-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { BotWorkspacePlace } from '../../shared/bots/bot-spawned-agent-mute'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'
import { OrcaRuntimeWithBots } from './orca-runtime-bots'

/** The bot side of the structured chat host and phone attention, layered on the bots it reads. */
export abstract class OrcaRuntimeWithBotSessionHost extends OrcaRuntimeWithBots {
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
      imessageBotId: () => this.imessageHost?.connectedBotId() ?? null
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
      prepareSessionLaunch: async (record: AgentSessionRecord, directory: string) => {
        const verifyLaunch = async () => {
          if (
            (record.sessionId.startsWith(WORKSPACE_SESSION) ||
              record.sessionId.startsWith(WORKSPACE_WORKER)) &&
            (record.permissionMode !== 'ask' ||
              directory !==
                (await workspaceLaunch(
                  this.getOrchestrationDb(),
                  record.sessionId,
                  record.location.workspaceId,
                  record.provider
                )))
          ) {
            throw new Error('The execution directory differs from the original group request.')
          }
        }
        await verifyLaunch()
        await botDeps.prepareSessionLaunch(record, directory)
        await verifyLaunch()
        if (
          record.sessionId.startsWith(WORKSPACE_SESSION) ||
          record.sessionId.startsWith(WORKSPACE_WORKER)
        ) {
          await recordWorkspaceLaunchEntity(this.getOrchestrationDb(), record.sessionId, directory)
        }
      },
      assertQueuedMessageAllowed: (sessionId: string, messageId: string) => {
        if (sessionId.startsWith(WORKSPACE_WORKER)) {
          workspaceExecution(this.getOrchestrationDb(), sessionId)
        }
        return this.assertStructuredQueuedMessageAllowed(sessionId, messageId)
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
        ),
      onWorkspaceChildExit: (proof: Parameters<typeof recordWorkspaceExitProof>[1]) => {
        if (
          !proof.sessionId.startsWith(WORKSPACE_SESSION) &&
          !proof.sessionId.startsWith(WORKSPACE_WORKER)
        ) {
          return
        }
        try {
          const db = this.getExistingOrchestrationDbForReceipts()
          if (db && !db.isClosed) {
            recordWorkspaceExitProof(db, proof)
          }
        } catch (error) {
          console.warn('[bot-groups] could not persist workspace exit proof', error)
        }
      },
      onWorkspaceChildPublished: (handle: {
        sessionId: string
        fence: number
        generation: string
        pid: number
        pgid: number
      }) => {
        if (
          !handle.sessionId.startsWith(WORKSPACE_SESSION) &&
          !handle.sessionId.startsWith(WORKSPACE_WORKER)
        ) {
          return
        }
        try {
          const db = this.getExistingOrchestrationDbForReceipts()
          if (db && !db.isClosed) {
            recordWorkspaceProcessHandle(db, {
              sessionId: handle.sessionId,
              fence: handle.fence,
              generation: handle.generation,
              pid: handle.pid,
              pgid: handle.pgid,
              startedAt: '',
              command: ''
            })
            void readOsProcessIdentity(handle.pid)
              .then((osInfo) => {
                if (!osInfo || db.isClosed) {
                  return
                }
                recordWorkspaceProcessHandle(db, {
                  sessionId: handle.sessionId,
                  fence: handle.fence,
                  generation: handle.generation,
                  pid: handle.pid,
                  pgid: osInfo.pgid,
                  startedAt: osInfo.startedAt,
                  command: osInfo.command
                })
              })
              .catch(() => undefined)
          }
        } catch (error) {
          console.warn('[bot-groups] could not persist workspace process handle', error)
        }
      }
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

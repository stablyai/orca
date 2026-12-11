import type { Bot } from '../../../../shared/bot-types'
import { botChatJournal } from '../../../bots/bot-chat-reads'
import { assertBotGroupQueuedMessageAllowed } from '../../../bots/bot-group-runtime'
import { botGroupSessionMembershipCurrent } from '../../../bots/bot-group-session-access'
import {
  botStructuredSessionWiring,
  type WiredBot
} from '../../../bots/bot-structured-session-wiring'
import { sessionRepliesInSlack } from '../../../external-conversations/external-conversation-links'
import type { AdmittedMessage } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { listeningClients } from '../../orchestration/federation/client-asks/client-ask-listeners'
import { isStructuredAttentionMuted } from '../lifecycle/structured-agent-session-mobile-attention'

export type BotSessionHostBootstrapContext = {
  runtime: OrcaRuntimeService
  getStore: () => RuntimeStore | null
  wiredBotsByHome: (workspaceId: string | null | undefined) => readonly Bot[]
  scrubBotToolSecrets: (bot: WiredBot) => Promise<void>
  onChatMessageAdmitted: (message: AdmittedMessage) => void
  teammateListsChat: (sessionId: string, workspaceId: string) => boolean
}

export function buildBotStructuredSessionHostDeps(
  ctx: BotSessionHostBootstrapContext,
  store: () => RuntimeStore
) {
  const { runtime } = ctx
  return {
    owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
      runtime.botItems.owedCommentAttachmentUploads(stateDirectory, root),
    ...botStructuredSessionWiring({
      store,
      botsAtInstall: ctx.getStore()?.getBots?.() ?? [],
      bots: runtime.bots,
      chats: botChatJournal(),
      work: runtime.botWork,
      lookAround: runtime.lookAround,
      requestTurnEnded: (sessionId, turnId, ended) =>
        runtime.botSessions.turnEnded(sessionId, turnId, ended),
      turnReplied: (sessionId, turnId) => runtime.botSessions.turnReplied(sessionId, turnId),
      recentChats: (botId, sessionId) => runtime.botSessions.recentChats(botId, sessionId),
      unansweredQuestionNote: (...args) => runtime.botSessions.unansweredQuestionNote(...args),
      botChats: (bot, sessionId) => runtime.botSessions.chatsOf(bot, sessionId),
      pairedBotRosters: runtime.pairedBotRosters.read,
      clientName: (installationId) => listeningClients(runtime, installationId)[0]?.name ?? null,
      scrubToolSecrets: (bot) => ctx.scrubBotToolSecrets(bot)
    }),
    assertQueuedMessageAllowed: (sessionId: string, messageId: string) =>
      assertBotGroupQueuedMessageAllowed(runtime, sessionId, messageId),
    onMessageAdmitted: (message: AdmittedMessage) => ctx.onChatMessageAdmitted(message),
    teammateListsChat: (sessionId: string, workspaceId: string) =>
      ctx.teammateListsChat(sessionId, workspaceId),
    // The read gate's group membership, so published command availability follows it.
    sessionMembershipCurrent: (sessionId: string) =>
      botGroupSessionMembershipCurrent(runtime, sessionId)
  }
}

export function buildBotAttentionDeliveryDeps(ctx: BotSessionHostBootstrapContext) {
  const { runtime } = ctx
  const isWorkspaceMuted = (id: string) => runtime.isWorkspaceNotificationMuted(id)
  type Muted = Parameters<typeof isStructuredAttentionMuted>
  return {
    isMuted: (scope: Muted[1], news: Muted[2]) =>
      isStructuredAttentionMuted(
        { isWorkspaceMuted, bots: () => ctx.wiredBotsByHome(scope.workspaceId) },
        scope,
        news
      ),
    readBotWorkspacePlace: (scope: Muted[1]) =>
      runtime.readBotWorkspacePlace(scope.workspaceId, scope.executionHostId),
    readBotGroupRoom: (sessionId: string) => runtime.botSessions.groupRoomOf(sessionId),
    repliesInSlack: (id: string) => {
      const store = ctx.getStore()
      return !!store && sessionRepliesInSlack(store, id)
    }
  }
}

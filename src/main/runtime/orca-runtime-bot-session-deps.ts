import { botChatJournal } from '../bots/bot-chat-reads'
import { botGroupSessionMembershipCurrent } from '../bots/bot-group-session-access'
import { botStructuredSessionWiring, type WiredBot } from '../bots/bot-structured-session-wiring'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { OrcaRuntimeService } from './orca-runtime'
import { listeningClients } from './orchestration/federation/client-asks/client-ask-listeners'

export function buildBotStructuredSessionHostDeps(input: {
  runtime: OrcaRuntimeService
  store: () => RuntimeStore
  botsAtInstall: readonly WiredBot[]
  scrubToolSecrets: (bot: WiredBot) => Promise<void>
  assertQueuedMessageAllowed: (sessionId: string, messageId: string) => void
}) {
  const { runtime } = input
  return {
    owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
      runtime.botItems.owedCommentAttachmentUploads(stateDirectory, root),
    ...botStructuredSessionWiring({
      store: input.store,
      botsAtInstall: input.botsAtInstall,
      bots: runtime.bots,
      chats: botChatJournal(),
      work: runtime.botWork,
      lookAround: runtime.lookAround,
      requestTurnEnded: (sessionId, turnId, ended) =>
        runtime.botSessions.turnEnded(sessionId, turnId, ended),
      turnReplied: (sessionId, turnId) => runtime.botSessions.turnReplied(sessionId, turnId),
      recentChats: (botId, sessionId) => runtime.botSessions.recentChats(botId, sessionId),
      unansweredQuestionNote: (sessionId, botId, clientMessageId) =>
        runtime.botSessions.unansweredQuestionNote(sessionId, botId, clientMessageId),
      botChats: (bot, sessionId) => runtime.botSessions.chatsOf(bot, sessionId),
      pairedBotRosters: runtime.pairedBotRosters.read,
      clientName: (installationId) => listeningClients(runtime, installationId)[0]?.name ?? null,
      scrubToolSecrets: input.scrubToolSecrets
    }),
    assertQueuedMessageAllowed: input.assertQueuedMessageAllowed,
    onMessageAdmitted: (message: AdmittedMessage) => runtime.onChatMessageAdmitted(message),
    // The read gate's group membership, so published command availability follows it.
    sessionMembershipCurrent: (sessionId: string) =>
      botGroupSessionMembershipCurrent(runtime, sessionId)
  }
}

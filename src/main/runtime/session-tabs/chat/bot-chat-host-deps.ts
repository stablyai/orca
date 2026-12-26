import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { createBotLookupIndex } from '#shared/bots/core/bot-lookup-index'
import type { botStructuredSessionWiring } from '../../../bots/chats/bot-structured-session-wiring'
import { botChatJournal } from '../../../bots/chats/bot-chat-reads'
import { loadedBotGroupMemberBotId } from '../../../bots/groups/bot-group-runtime-registry'
import { botGroupSessionMembershipCurrent } from '../../../bots/groups/bot-group-session-access'
import type { SuggestInput } from '../../../bots/look-around/bot-look-around-state'
import { suggestFromLook } from '../../../bots/look-around/bot-look-around-suggest'
import { noteBotPermissionPicked } from '../../../bots/workspaces/bot-home-permission-sync'
import { installClaudeAccountPins } from '../../../claude-accounts/profiles/routing/claude-account-pins'
import type { AdmittedMessage } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { SessionEnvLaunch } from '../../agent-session/launch/structured-session-env-resolver'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { launchClaudeAccountOf } from '../../orchestration/db/launch-accounts/launch-claude-account-lookup'
import { listeningClients } from '../../orchestration/federation/client-asks/client-ask-listeners'
import type { StructuredChatHostDeps } from './structured-chat-host-contract'

type BotWiring = typeof botStructuredSessionWiring

/** The chat host's bot side: their sessions' tools and memory, Look around, and the queued-message gate.
 *  The lazily loaded host bootstrap passes `wire`, keeping the bot wiring off the boot bundle. */
export function botChatHostDeps(
  deps: StructuredChatHostDeps,
  store: () => RuntimeStore,
  wire: BotWiring
) {
  const { host, orchestration, bots, mail, chats } = deps
  const wired = wireBotSessions(deps, store, wire)
  return {
    owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
      bots.botItems.owedCommentAttachmentUploads(stateDirectory, root),
    ...wired,
    suggestFromLook: (sessionId: string, input: SuggestInput) =>
      suggestFromLook(bots.lookAround, sessionId, input),
    resolveSessionEnv: async (record: AgentSessionRecord, launch?: SessionEnvLaunch) => {
      if (wired.isBotHome(record.location.workspaceId) || wired.readOnlySession(record.sessionId)) {
        return wired.resolveSessionEnv(record, launch)
      }
      const { resolveChatProjectEnv } =
        await import('../../agent-session/environment/chat-project-env')
      return resolveChatProjectEnv(record, store(), bots.botGroupHomeIds, {
        read: () => orchestration.getExistingOrchestrationDbForReceipts(),
        path: () => orchestration.orchestrationDbPath()
      })
    },
    assertQueuedMessageAllowed: (sessionId: string, messageId: string) =>
      mail.assertStructuredQueuedMessageAllowed(sessionId, messageId),
    restartContinued: () => chats().structuredAgentSessionLaunchContinuation.done,
    onMessageAdmitted: (message: AdmittedMessage) => bots.onChatMessageAdmitted(message),
    onPermissionPicked: (sessionId: string, callerKey: string) =>
      noteBotPermissionPicked(bots.bots, sessionId, callerKey, (id) =>
        loadedBotGroupMemberBotId(host.key, id)
      ),
    teammateListsChat: (sessionId: string, workspaceId: string) =>
      chats().teammateListsChat(sessionId, workspaceId),
    // The read gate's group membership, so published command availability follows it.
    sessionMembershipCurrent: (sessionId: string) =>
      botGroupSessionMembershipCurrent(host.service, sessionId)
  }
}

function wireBotSessions(
  { host, orchestration, bots }: StructuredChatHostDeps,
  store: () => RuntimeStore,
  wire: BotWiring
): ReturnType<BotWiring> {
  const homes = createBotLookupIndex(() => host.store?.getBots?.() ?? [])
  // A chat started with `--account` runs on that account; every other chat in a bot's home (Home
  // Chat, other chats, automation runs) runs on the bot's own account.
  installClaudeAccountPins({
    bot: (workspaceId) => homes.byHome(workspaceId)?.claudeAccountId ?? null,
    // Opens an existing DB on demand: a chat restored at startup can launch before anything
    // else has opened it, and a missed binding would start it on the host selection.
    launch: (sessionId) =>
      launchClaudeAccountOf(orchestration.getExistingOrchestrationDb(), sessionId)
  })
  return wire({
    store,
    botsAtInstall: host.store?.getBots() ?? [],
    bots: bots.bots,
    rootOfSession: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
    groupMemberBotId: (id) => loadedBotGroupMemberBotId(host.key, id),
    chats: botChatJournal(),
    work: bots.botWork,
    lookAround: bots.lookAround,
    requestTurnEnded: (sessionId, turnId, ended) =>
      bots.botSessions.turnEnded(sessionId, turnId, ended),
    turnReplied: (sessionId, turnId, placed) =>
      bots.botSessions.turnReplied(sessionId, turnId, placed),
    recentChats: (botId, sessionId) => bots.botSessions.recentChats(botId, sessionId),
    unansweredQuestionNote: (...args) => bots.botSessions.unansweredQuestionNote(...args),
    botChats: (bot, sessionId) => bots.botSessions.chatsOf(bot, sessionId),
    pairedBotRosters: bots.pairedBotRosters.read,
    clientName: (installationId) => listeningClients(host.key, installationId)[0]?.name ?? null,
    scrubToolSecrets: (bot, agent) => bots.scrubBotToolSecrets(bot, agent),
    imessageBotId: () => bots.imessageHost?.connectedBotId() ?? null,
    orchestrationDb: () => orchestration.getExistingOrchestrationDbForReceipts()
  })
}

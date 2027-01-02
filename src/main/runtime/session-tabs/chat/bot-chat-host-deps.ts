import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { botStructuredSessionWiring } from '../../../bots/chats/bot-structured-session-wiring'
import { botA2aLaunchPolicy } from '../../../bots/a2a/bot-a2a-launch-policy'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { knownBotOwnNames } from '../../../bots/access/bot-own-names'
import { botGitHubOf, noGitHubEnv } from '../../../bots/github/bot-github-runtime'
import {
  noteChatStart,
  noteStartedAccount,
  startedAway
} from '../../../bots/github/started-github-account'
import { gitHubIsHandledOutside } from '../../../bots/github/bot-github-sign-in'
import { sharesToolProcess } from '../../../agent-acp/acp-launch-registry'
import {
  chatStartsWithoutGitHub,
  chatTaskHasEnded
} from '../../orchestration/workers/launch/worker-without-github-mark'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { botChatJournal } from '../../../bots/chats/bot-chat-reads'
import { assertAuthorStillInChat } from '../../../bots/team-share/waiting-message-author'
import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import { chatPaused } from '../../../bots/chats/bot-paused-mail'
import { loadedBotGroupMemberBotId } from '../../../bots/groups/bot-group-runtime-registry'
import { botGroupSessionMembershipCurrent } from '../../../bots/groups/bot-group-session-access'
import type { SuggestInput } from '../../../bots/look-around/bot-look-around-state'
import { suggestFromLook } from '../../../bots/look-around/bot-look-around-suggest'
import { noteBotPermissionPicked } from '../../../bots/workspaces/bot-home-permission-sync'
import type { AdmittedMessage } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { SessionEnvLaunch } from '../../agent-session/launch/structured-session-env-resolver'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { listeningClients } from '../../orchestration/federation/client-asks/client-ask-listeners'
import { botsHearBotsInTeams, listsTeams } from '#shared/connector-cloud-features'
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
  const gitHub = botGitHubOf(bots)
  const canFollowGitHub = (sessionId: string) => wired.readOnlySession(sessionId) !== 'external-a2a'
  const botOfChat = async (sessionId: string) => {
    const { botOfWorkerChat } = await import('../../../bots/github/bot-of-worker-chat')
    const worker = botOfWorkerChat(bots, orchestration, sessionId)
    return worker?.working ? worker.bot : botOfSession(bots.records, sessionId)
  }
  // After its task a worker's chat is its person's, whose commits carry their own name.
  const mayOutliveTask = (sessionId: string) =>
    startedAway(sessionId) && botOfSession(bots.records, sessionId) === null
  const outlivedTask = (sessionId: string) => {
    const db = mayOutliveTask(sessionId) && orchestration.getExistingOrchestrationDbForReceipts()
    return db && chatTaskHasEnded(db, sessionId)
  }
  return {
    owedItemAttachmentUploads: (stateDirectory: string, root: string) =>
      bots.botItems.owedCommentAttachmentUploads(stateDirectory, root),
    ...wired,
    // A bot's GitHub account reaches its open chats as its tools do: with their next turn.
    launchTools: {
      ...wired.launchTools,
      changed: async (sessionId: string) =>
        (canFollowGitHub(sessionId) &&
          (outlivedTask(sessionId) ||
            (await gitHub.hasOtherAccount(sessionId, () => botOfChat(sessionId))))) ||
        (await wired.launchTools.changed(sessionId)),
      outdated: (sessionId: string) =>
        (canFollowGitHub(sessionId) &&
          (mayOutliveTask(sessionId) || gitHub.mayHaveOtherAccount(sessionId))) ||
        wired.launchTools.outdated(sessionId)
    },
    suggestFromLook: (sessionId: string, input: SuggestInput) =>
      suggestFromLook(bots.lookAround, sessionId, input),
    resolveSessionEnv: async (
      record: AgentSessionRecord,
      launch?: SessionEnvLaunch,
      readOnly?: ReadOnlySessionMode | null
    ) => {
      if (
        readOnly ||
        wired.isBotHome(record.location.workspaceId) ||
        wired.readOnlySession(record.sessionId)
      ) {
        return wired.resolveSessionEnv(record, launch, readOnly)
      }
      const { resolveChatProjectEnv } =
        await import('../../agent-session/environment/chat-project-env')
      return resolveChatProjectEnv(record, store(), bots.botGroupHomeIds, {
        read: () => orchestration.getExistingOrchestrationDbForReceipts(),
        path: () => orchestration.orchestrationDbPath()
      })
    },
    resolveGitHubEnv: async (record: AgentSessionRecord, env: Readonly<Record<string, string>>) => {
      const db = orchestration.getExistingOrchestrationDbForReceipts()
      const isWithout = db !== null && chatStartsWithoutGitHub(db, record.sessionId)
      noteChatStart(record.sessionId, isWithout)
      noteStartedAccount(record.sessionId, null)
      if (isWithout) {
        return noGitHubEnv(env)
      }
      if (wired.readOnlySession(record.sessionId)) {
        return {}
      }
      if (!(await gitHub.mayChangeChats())) {
        if (!sharesToolProcess(record.provider) && !gitHubIsHandledOutside(env)) {
          gitHub.noteStartWithoutAccount(record.sessionId)
        }
        return {}
      }
      const { botOfWorkerChat } = await import('../../../bots/github/bot-of-worker-chat')
      const worker = botOfWorkerChat(bots, orchestration, record.sessionId)
      const bot =
        botOfHomeWorkspace(bots.records.list(), record.location.workspaceId) ??
        (worker?.working ? worker.bot : null)
      return gitHub.launchEnv(record.sessionId, bot, record.provider, env)
    },
    assertQueuedMessageAllowed: (
      sessionId: string,
      messageId: string,
      typedBy: AgentJournalTypedBy | undefined
    ) => {
      assertAuthorStillInChat(host.service, sessionId, messageId, typedBy)
      mail.assertStructuredQueuedMessageAllowed(sessionId, messageId)
    },
    chatPaused: (sessionId: string, founding?: AgentSessionConversationView) =>
      chatPaused(host.service, sessionId, founding),
    restartContinued: () => chats().structuredAgentSessionLaunchContinuation.done,
    onMessageAdmitted: (message: AdmittedMessage) => bots.onChatMessageAdmitted(message),
    onPermissionPicked: (sessionId: string, callerKey: string) =>
      noteBotPermissionPicked(bots.records, sessionId, callerKey, (id) =>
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
  return wire({
    store,
    a2a: botA2aLaunchPolicy(host.key, (sessionId) =>
      orchestration
        .getExistingOrchestrationDbForReceipts()
        ?.botConversationActsFor.getBotConversationActsFor(sessionId)
    ),
    botsAtInstall: host.store?.getBots() ?? [],
    bots: bots.records,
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
    writerLines: {
      line: (...args) => bots.botSessions.writerLines.line(...args),
      forget: (sessionId) => bots.botSessions.writerLines.forget(sessionId)
    },
    botChats: (bot, sessionId) => bots.botSessions.chatsOf(bot, sessionId),
    pairedBotRosters: bots.pairedBotRosters.read,
    clientName: (installationId) => listeningClients(host.key, installationId)[0]?.name ?? null,
    scrubToolSecrets: (bot, agent) => bots.scrubBotToolSecrets(bot, agent),
    imessageBotId: () => bots.imessageHost?.connectedBotId() ?? null,
    cloudHasTeams: () => listsTeams(bots.getConnectorCloud()?.cloudFeatures()),
    teamsBotsHear: () => botsHearBotsInTeams(bots.getConnectorCloud()?.cloudFeatures()),
    ownNames: (bot, chat) => knownBotOwnNames(bots, bot, chat),
    orchestrationDb: () => orchestration.getExistingOrchestrationDbForReceipts()
  })
}

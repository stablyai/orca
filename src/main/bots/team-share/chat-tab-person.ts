// Whose tab a chat is, read from what was recorded when it, or the work it does, was started. A
// worker does the work of the chat that started its Run and acts for whom that chat acts (as its
// mail does, `creatorSession`), so its tab is that chat's person, read from the Run's recorded
// creators. Only a shared agent's Home has more than one list; everywhere else a worker's tab is the
// host's, as it always was.
import type { Bot } from '../../../shared/bot-types'
import { botShareUsable } from '../../../shared/bots/bot-team-shares'
import {
  botHomeOfSession,
  botHomeOpenable,
  botHomePlaceholderAccount
} from '../../../shared/bots/bot-home-of'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { botHomeOfChat, type BotConversationActsForSources } from '../bot-conversation-acts-for'
import { homeChatActsFor } from './bot-share-chats'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  actsForTabPerson,
  botHomeTabPerson,
  HOST_STATE_PERSON,
  tabListPerson,
  type NewChatTabPerson,
  type TabListRef
} from './teammate-rules'
import { isPeerCoordinatorAddress } from '../../runtime/orchestration/addressing/orchestration-caller-identity'

const MAX_CREATOR_HOPS = 8

/** The Home of a shared agent (one with a teammate's usable share) a workspace is, if any. */
export function sharedHomeAgent(worktreeId: string, bots: readonly Bot[]): Bot | undefined {
  return bots.find(
    (bot) =>
      folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId &&
      bot.shares?.some((share) => share.kind === 'account' && botShareUsable(share))
  )
}

/** Finds the list a terminal is in, by its handle or pane (`getStatusTabList`). */
type TerminalTabLists = {
  getStatusTabList(identity: { paneKey: string; terminalHandle?: string }): TabListRef | null
}

/** A worker's tab in `worktreeId`, for the Run its Dispatch belongs to: the starting chat's or
 *  terminal's person, a paired Orca's the owner's; a Run no one started, or whose terminal Orca can
 *  no longer place, is no one's. */
export function workerTabPerson(
  sources: BotConversationActsForSources & TerminalTabLists,
  bots: readonly Bot[],
  dispatch: DispatchContextRow | undefined,
  worktreeId: string
): NewChatTabPerson {
  const agent = sharedHomeAgent(worktreeId, bots)
  const db = sources.getOrchestrationDb()
  if (!agent) {
    return HOST_STATE_PERSON
  }
  let root = dispatch
  for (let hop = 0; root?.creator_dispatch_id && hop < MAX_CREATOR_HOPS; hop += 1) {
    const creator = db.getDispatchContextById(root.creator_dispatch_id)
    if (!creator) {
      break
    }
    root = creator
  }
  if (!root) {
    return 'no-one'
  }
  if (root.creator_orca_session_id === null) {
    return root.creator_handle === null
      ? 'no-one'
      : isPeerCoordinatorAddress(root.creator_handle)
        ? HOST_STATE_PERSON
        : terminalTabPerson(sources, root.creator_handle, root.creator_pane_key)
  }
  return startingChatTabPerson(sources, bots, agent, root.creator_orca_session_id)
}

/** A chat's person as the starter of work in a shared agent's Home: whose Home Chat it is, else
 *  whom it acts for (`homeChatActsFor`; a teammate alone, else the owner, as that chat's own tab
 *  is). A chat outside any Home with no record cannot say, so its work is no one's. */
export function startingChatTabPerson(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  agent: Bot,
  sessionId: string
): NewChatTabPerson {
  const rootOf = createChatOrcaSessionIdResolver()
  const root = rootOf(sessionId)
  const placeholder = botHomePlaceholderAccount(root)
  const home =
    placeholder !== null ? { accountId: placeholder } : botHomeOfSession(agent, root, rootOf)
  if (home !== null) {
    return botHomeOpenable(agent, home) ? botHomeTabPerson(agent.id, home) : HOST_STATE_PERSON
  }
  const actsFor = homeChatActsFor(sources, bots, root)
  return actsFor ? actsForTabPerson(agent, actsFor) : 'no-one'
}

/** Whom a chat's tab is for. A worker's is its Run's (`workerTabPerson`). Any other chat's is its
 *  stamp, whom it was created for: one in an agent's Home that acts for one of its teammates alone
 *  is theirs (their Home Chat, a New chat they started); every other chat is the owner's. */
export function chatTabPersonOf(
  sources: BotConversationActsForSources & TerminalTabLists,
  bots: readonly Bot[],
  sessionId: string
): NewChatTabPerson {
  const db = sources.getOrchestrationDb()
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  if (worker) {
    const run = db.getLatestDispatchForTerminal(worker.handle, worker.paneKey)
    return workerTabPerson(sources, bots, run, worker.worktreeId)
  }
  const workspaceId =
    getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.location.workspaceId
  const bot = bots.find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === workspaceId)
  return bot ? botHomeTabPerson(bot.id, botHomeOfChat(sources, bot, sessionId)) : HOST_STATE_PERSON
}

/** Whose terminal starts a Run: the person of the list it is in (`tabListPerson`). */
function terminalTabPerson(
  sources: TerminalTabLists,
  handle: string,
  paneKey: string | null
): NewChatTabPerson {
  const list = sources.getStatusTabList({ paneKey: paneKey ?? '', terminalHandle: handle })
  return list ? tabListPerson(list) : 'no-one'
}

// Whose tab a chat is, read from what was recorded when it, or the work it does, was started. A
// worker's tab is its Run's starter's (`starter_person`, stamped once as the Run starts). Only a
// shared agent's Home has more than one list; everywhere else a worker's tab is the host's.
import type { Bot } from '../../../shared/bot-types'
import { botShareUsable } from '../../../shared/bots/sharing/bot-team-shares'
import { botHomeKey, botHomeOpenable, type BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  botHomeOfChat,
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../access/bot-conversation-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  botHomeTabPerson,
  HOST_STATE_PERSON,
  isTeammateTabList,
  tabListTeammate,
  type NewChatTabPerson,
  type TabTeammate
} from './teammate-rules'
import { chatWorkPerson } from './work-person'

/** The Home of a shared agent (one with a teammate's usable share) a workspace is, if any. */
export function sharedHomeAgent(worktreeId: string, bots: readonly Bot[]): Bot | undefined {
  return bots.find(
    (bot) =>
      folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId &&
      bot.shares?.some((share) => share.kind === 'account' && botShareUsable(share))
  )
}

/** A worker's tab in `worktreeId`, for the Run its Dispatch belongs to: whose work it is, as stamped
 *  when it started (`starter_person`). A worker with no Dispatch is no one's. */
export function workerTabPerson(
  bots: readonly Bot[],
  dispatch: DispatchContextRow | undefined,
  worktreeId: string
): NewChatTabPerson {
  const agent = sharedHomeAgent(worktreeId, bots)
  return agent ? starterTabPerson(agent, runStarter(dispatch)) : HOST_STATE_PERSON
}

/** Whose work a chat is (a `starter_person` value), and whom its tab is for. A worker's is its Run's
 *  starter, its tab theirs in the Home it works in. Any other chat's (a worker's whose Run is gone
 *  too) is its creation stamp: in an agent's Home, whose Home it falls under; else the teammate
 *  whose chat it is (`chatWorkPerson`), shared still or not (a removed one's work and Home tab are
 *  no one's, never the owner's); else the owner's. */
export function chatPersonOf(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  sessionId: string
): { starter: string; tab: NewChatTabPerson } {
  // Tab writes and closes ask on every profile; with no database no chat has a Run or a record.
  const db = sources.getExistingOrchestrationDb()
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const run = worker
    ? db?.dispatchLookup.getLatestDispatchForTerminal(worker.handle, worker.paneKey)
    : undefined
  if (worker && run) {
    const starter = runStarter(run)
    const agent = sharedHomeAgent(worker.worktreeId, bots)
    return { starter, tab: agent ? starterTabPerson(agent, starter) : HOST_STATE_PERSON }
  }
  // A worker chat whose Run is gone (a reset) is read as any chat is: by its own stamp.
  const workspaceId =
    getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.location.workspaceId
  const home = bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceId)
  const of = home ? botHomeOfChat(sources, home, sessionId) : 'owner'
  // The list it was opened in, when recorded: whoever wrote it, it stays there while that list does.
  const listed = home ? listedTabPerson(sources, home, sessionId) : undefined
  const tab = home ? (listed ?? botHomeTabPerson(home.id, of)) : HOST_STATE_PERSON
  if (of !== 'owner') {
    return { starter: botHomeKey(of), tab }
  }
  const person = chatWorkPerson(
    readBotConversationActsFor(sources, createChatOrcaSessionIdResolver()(sessionId), db)
  )
  if (person === 'owner') {
    return { starter: 'owner', tab }
  }
  // Theirs though their share is gone: no one's in the Home, never the owner's.
  return { starter: botHomeKey(person), tab: home && listed === undefined ? 'no-one' : tab }
}

/** Whom a chat's tab is for (`chatPersonOf`): a worker's, its Run's starter's list in the Home; any
 *  other chat in an agent's Home, whose Home it falls under; every other chat, the host's. */
export function chatTabPersonOf(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  sessionId: string
): NewChatTabPerson {
  return chatPersonOf(sources, bots, sessionId).tab
}

/** The teammate whose own tab a chat in `worktreeId` is, as the Resource Manager groups its process;
 *  null for the owner's and for any chat outside a shared agent's Home, read without its records. */
export function chatTeammateOf(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  sessionId: string,
  worktreeId: string
): TabTeammate | null {
  if (!sharedHomeAgent(worktreeId, bots)) {
    return null
  }
  const tab = chatTabPersonOf(sources, bots, sessionId)
  return tab !== 'no-one' && isTeammateTabList(tab) ? tabListTeammate(tab) : null
}

/** The tab a worker a Dispatch started takes in `agent`'s Home: the starter's own list there, the
 *  owner's for his own work, and none for a starter that is no teammate of this agent's, or unknown. */
export function starterTabPerson(
  agent: Pick<Bot, 'id' | 'shares'>,
  starter: string
): NewChatTabPerson {
  const of = starterHomeOf(starter)
  if (of === 'owner') {
    return 'owner'
  }
  return of.accountId && botHomeOpenable(agent, of) ? botHomeTabPerson(agent.id, of) : 'no-one'
}

// Only the owner's own profile has Dispatches from before starters were stamped: as they were.
/** A Dispatch's stamped starter (`starter_person`); none with no Dispatch. */
export function runStarter(dispatch: DispatchContextRow | undefined): string {
  return dispatch ? (dispatch.starter_person ?? 'owner') : 'no-one'
}

/** A `starter_person` value as a person: `account:<id>` a teammate (an empty id for `no-one`). */
function starterHomeOf(starter: string): BotHomeOf {
  if (starter === 'owner') {
    return 'owner'
  }
  return { accountId: starter.startsWith('account:') ? starter.slice('account:'.length) : '' }
}

/** The list a chat was made in by someone it does not act for (`listHolder`): a teammate's, by the
 *  owner or another teammate viewing it, theirs while they may have a Home, else no one's; the
 *  owner's, by a teammate viewing his. */
function listedTabPerson(
  sources: BotConversationActsForSources,
  home: Pick<Bot, 'id' | 'shares'>,
  sessionId: string
): NewChatTabPerson | undefined {
  const holder = readBotConversationActsFor(
    sources,
    createChatOrcaSessionIdResolver()(sessionId)
  )?.listHolder
  if (holder === undefined) {
    return undefined
  }
  if (holder === 'owner') {
    return 'owner'
  }
  const teammate = isTeammateTabList(holder) ? tabListTeammate(holder) : null
  return teammate?.botId === home.id && botHomeOpenable(home, teammate)
    ? botHomeTabPerson(home.id, teammate)
    : 'no-one'
}

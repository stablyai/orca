// Whose tab a chat is, read from what was recorded when it, or the work it does, was started. A
// worker's tab is its Run's starter's (`starter_person`, stamped once as the Run starts). Only a
// shared agent's Home has more than one list; everywhere else a worker's tab is the host's.
import type { Bot } from '../../../shared/bot-types'
import { botShareUsable } from '../../../shared/bots/bot-team-shares'
import {
  botHomeKey,
  botHomeOfActsFor,
  botHomeOpenable,
  type BotHomeOf
} from '../../../shared/bots/bot-home-of'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  botHomeOfChat,
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../bot-conversation-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { botHomeTabPerson, HOST_STATE_PERSON, type NewChatTabPerson } from './teammate-rules'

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
  return agent ? starterTabPerson(agent, dispatchStarter(dispatch)) : HOST_STATE_PERSON
}

/** Whose work a chat is (a `starter_person` value), and the agent's Home it may take a tab in. A
 *  worker's is its Run's starter, in the Home it works in. Any other chat's is its creation stamp: in
 *  an agent's Home, whose Home it falls under; elsewhere, the one teammate it acts for, else the
 *  owner's. */
export function chatPersonOf(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  sessionId: string
): { starter: string; home: Bot | undefined; worker: boolean } {
  const db = sources.getOrchestrationDb()
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  if (worker) {
    const run = db.getLatestDispatchForTerminal(worker.handle, worker.paneKey)
    return {
      starter: dispatchStarter(run),
      home: sharedHomeAgent(worker.worktreeId, bots),
      worker: true
    }
  }
  const workspaceId =
    getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.location.workspaceId
  const home = bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceId)
  if (home) {
    return { starter: botHomeKey(botHomeOfChat(sources, home, sessionId)), home, worker: false }
  }
  const recorded = readBotConversationActsFor(sources, createChatOrcaSessionIdResolver()(sessionId))
  const teammate = recorded
    ? bots.map((bot) => botHomeOfActsFor(bot, recorded.actsFor)).find((of) => of !== 'owner')
    : undefined
  return { starter: botHomeKey(teammate ?? 'owner'), home: undefined, worker: false }
}

/** Whom a chat's tab is for (`chatPersonOf`): a worker's, its Run's starter's list in the Home; any
 *  other chat in an agent's Home, whose Home it falls under; every other chat, the host's. */
export function chatTabPersonOf(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  sessionId: string
): NewChatTabPerson {
  const { starter, home, worker } = chatPersonOf(sources, bots, sessionId)
  if (!home) {
    return HOST_STATE_PERSON
  }
  return worker
    ? starterTabPerson(home, starter)
    : botHomeTabPerson(home.id, starterHomeOf(starter))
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
function dispatchStarter(dispatch: DispatchContextRow | undefined): string {
  return dispatch ? (dispatch.starter_person ?? 'owner') : 'no-one'
}

/** A `starter_person` value as a person: `account:<id>` a teammate (an empty id for `no-one`). */
function starterHomeOf(starter: string): BotHomeOf {
  if (starter === 'owner') {
    return 'owner'
  }
  return { accountId: starter.startsWith('account:') ? starter.slice('account:'.length) : '' }
}

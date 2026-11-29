// Whose tab a chat is, read from what was recorded when it, or the work it does, was started. A
// worker's tab is its Run's starter's (`starter_person`, stamped once as the Run starts). Only a
// shared agent's Home has more than one list; everywhere else a worker's tab is the host's.
import type { Bot } from '../../../shared/bot-types'
import { botShareUsable } from '../../../shared/bots/bot-team-shares'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import { botHomeOfChat, type BotConversationActsForSources } from '../bot-conversation-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { botHomeTabPerson, HOST_STATE_PERSON, type NewChatTabPerson } from './teammate-rules'
import { starterTabPerson } from './dispatch-starter'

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
  if (!agent) {
    return HOST_STATE_PERSON
  }
  // Only the owner's own profile has Dispatches from before starters were stamped: as they were.
  return dispatch ? starterTabPerson(agent, dispatch.starter_person ?? 'owner') : 'no-one'
}

/** Whom a chat's tab is for. A worker's is its Run's (`workerTabPerson`). Any other chat's is its
 *  stamp, whom it was created for: one in an agent's Home that acts for one of its teammates alone
 *  is theirs (their Home Chat, a New chat they started); every other chat is the owner's. */
export function chatTabPersonOf(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  sessionId: string
): NewChatTabPerson {
  const db = sources.getOrchestrationDb()
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  if (worker) {
    const run = db.getLatestDispatchForTerminal(worker.handle, worker.paneKey)
    return workerTabPerson(bots, run, worker.worktreeId)
  }
  const workspaceId =
    getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.location.workspaceId
  const bot = bots.find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === workspaceId)
  return bot ? botHomeTabPerson(bot.id, botHomeOfChat(sources, bot, sessionId)) : HOST_STATE_PERSON
}

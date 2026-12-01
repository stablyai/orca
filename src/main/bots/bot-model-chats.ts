// The chats in a bot's home a model change may reach, each with why it is left alone when it is.
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  botModelValues,
  type BotModelChat,
  type BotModelChatSkip
} from '../../shared/bots/bot-model-change'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { readSessionParties } from '../runtime/orchestration/addressing/session-party-reader'
import {
  isRecordedStructuredWorkerSession,
  resolveStructuredWorkerIdentityForRoot
} from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { listBotChats } from '../runtime/rpc/methods/bots-chats'
import { isBotBackgroundRun, type BotBackgroundRuns } from './bot-background-run-records'

type BotModelBot = Pick<Bot, 'agent' | 'folderWorkspaceId' | 'chatSessionId'>

/** Whether each of these sessions is a worker: by its minted identity, its terminal row, or any
 *  Dispatch that named it (older rows record no process, and a chat given a Dispatch is one too). */
function workersAmong(db: OrchestrationDb, ids: readonly string[]): (id: string) => boolean {
  const parties = readSessionParties(db, ids)
  const dispatched = db.readDispatchedSessionIds(ids)
  return (id) =>
    isOrcaSessionId(id) &&
    (dispatched.has(id) ||
      resolveStructuredWorkerIdentityForRoot(id, parties) !== null ||
      isRecordedStructuredWorkerSession(id, parties))
}

function inBotHome(
  record: AgentSessionConversationView,
  bot: BotModelBot,
  backgroundRuns: BotBackgroundRuns
): record is AgentSessionConversationView & { sessionId: OrcaSessionId } {
  return (
    isOrcaSessionId(record.sessionId) &&
    clearedInto(record) === null &&
    botOfHomeWorkspace([bot], record.location.workspaceId) !== null &&
    !isBotBackgroundRun(backgroundRuns, record)
  )
}

/** Why one chat is no longer the bot's to write, read again right before its write; null while it is. */
export function botModelChatRefusal(
  store: AgentSessionRecordReader,
  db: OrchestrationDb,
  bot: BotModelBot,
  backgroundRuns: BotBackgroundRuns,
  sessionId: string
): string | null {
  const record = store.getRecord(sessionId)
  if (!record || !inBotHome(record, bot, backgroundRuns)) {
    return 'It is no longer one of this bot’s chats on this host.'
  }
  if (record.provider !== bot.agent) {
    return `It runs ${record.provider} now.`
  }
  const root = createCanonicalOrcaSessionResolver(store)(record.sessionId)
  const isWorker = workersAmong(db, [root, record.sessionId])
  return isWorker(root) || isWorker(record.sessionId) ? 'It is a Dispatch’s worker now.' : null
}

/** Every conversation in the bot's home but its background runs, newest lineage member each. */
export function readBotModelChats(
  store: AgentSessionRecordReader,
  db: OrchestrationDb,
  bot: BotModelBot,
  backgroundRuns: BotBackgroundRuns
): BotModelChat[] {
  const rootOf = createCanonicalOrcaSessionResolver(store)
  const records = store.listRecords().filter((record) => inBotHome(record, bot, backgroundRuns))
  const roots = records.map((record) => rootOf(record.sessionId))
  const lineage = [...new Set([...roots, ...records.map((record) => record.sessionId)])]
  const isWorker = workersAmong(db, lineage)
  // The mail check's own reading: a closed chat still starts on its record when reopened, but one
  // another host runs, or whose /clear successor can't be read, is not this host's to write.
  const reach = new Map(
    listBotChats(store, db, bot, null, backgroundRuns).map((row) => [row.id, row])
  )
  const home =
    bot.chatSessionId && isOrcaSessionId(bot.chatSessionId) ? rootOf(bot.chatSessionId) : null
  return records.map((record, index) => {
    const id = roots[index]!
    const row = reach.get(id)
    const unreachable = row?.reason === 'ended' ? undefined : row?.reason
    const skip: BotModelChatSkip | undefined =
      isWorker(id) || isWorker(record.sessionId)
        ? 'worker'
        : record.provider !== bot.agent
          ? 'provider-mismatch'
          : !row
            ? 'unverifiable'
            : unreachable
    return {
      sessionId: record.sessionId,
      id,
      title: record.conversationName ?? null,
      home: id === home,
      closed: row?.closed ?? true,
      provider: record.provider,
      current: botModelValues(record.options),
      ...(skip ? { skip } : {})
    }
  })
}

// Names what keeps a side chat open for `orca bot chats close`: the mail, request, worker or Run by id.
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { botAddressArgument } from '../../shared/bot-roster'
import type { Bot } from '../../shared/bot-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { clipTitle, readSideChatOpenQuestions, readSideChatRuns } from './bot-side-chat-active-runs'

const titled = (title: string | null) => (title ? ` "${title}"` : '')

/** Why `sideChatOwesNothingSync` said no, most specific first. */
export function sideChatDebtReason(
  db: OrchestrationDb | null,
  fromIds: readonly OrcaSessionId[]
): string {
  const [worker] = readSideChatRuns(db, fromIds).workers
  if (worker) {
    return `Its worker${titled(worker.title)} is still running (dispatch ${worker.id}).`
  }
  for (const id of fromIds) {
    const mail = db?.db
      .prepare('SELECT id FROM messages WHERE to_handle = ? AND read = 0 ORDER BY sequence LIMIT 1')
      .get(formatOrcaSessionAddress(id))
    if (typeof mail?.id === 'string') {
      return `It has unread mail (${mail.id}).`
    }
  }
  const [sent] = readSideChatOpenQuestions(db, fromIds)
  if (sent) {
    return `It waits for an answer to ${sent.id}${titled(sent.subject)}, sent to ${sent.to}.`
  }
  const [runId] = readSideChatRuns(db, fromIds, false).runIds
  if (runId) {
    return `Its Run ${runId} still has unfinished tasks, gates, questions or unread mail.`
  }
  return 'It has running workers, unread mail or an unanswered request.'
}

/** A handoff the chat read and no one has answered: closing it would leave the sender waiting. */
export function unansweredHandoffReason(
  db: OrchestrationDb | null,
  bots: readonly Bot[],
  botId: string,
  fromIds: readonly OrcaSessionId[]
): string | null {
  if (!db) {
    return null
  }
  const mailboxes = new Set<string>(fromIds.map((id) => formatOrcaSessionAddress(id)))
  for (const orcaSessionId of fromIds) {
    const coordinator = { orcaSessionId, paneKey: null, terminalHandle: null }
    for (const run of db.runsBoundToCoordinator(coordinator)) {
      mailboxes.add(`run:${run.id}`)
    }
  }
  const owed = db.listOpenBotHandoffs(botId).find(({ message }) => mailboxes.has(message.to_handle))
  if (!owed) {
    return null
  }
  const { id, subject } = owed.message
  const sender = bots.find((bot) => bot.id === owed.request.from_bot_id)
  const from = sender ? ` from ${botAddressArgument(sender.name)}` : ''
  return `It has not answered handoff ${id}${titled(clipTitle(subject))}${from}. Answer it from any of this bot's chats with orca orchestration reply --id ${id} --body '<outcome>'.`
}

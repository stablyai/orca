import { settleDeadGroupMailTurns } from './bot-group-dead-mail-turns'
import { collectRemoteAnswers, presentPageAnswers } from './bot-group-remote-answers'
import type { BotGroupRuntime } from './bot-group-runtime'
import { presentBotGroupPageMessage } from './bot-group-turn-rows'

// Why: a page rides in one 4 MiB remote reply with the group record; the same scale as a replies batch.
const BOT_GROUP_PAGE_BUDGET = 1024 * 1024

/** One room's latest page: its newest posts that fit the page budget, at least one. Its `group`
 *  carries that room's member sessions. */
export function readBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  beforeSequence?: number,
  threadId?: string,
  includeReplies = false
) {
  const group = groups.store.room(groupId, threadId)
  const messages = collectRemoteAnswers(
    groups,
    groups.store.roomMessages(groupId, threadId, 40, beforeSequence)
  )
  settleDeadGroupMailTurns(groups, messages)
  // Peer request lines stay, with their output confined to the mail exchange; a mail line keeps its
  // recipient in author when the private turn is stripped.
  const page = presentPageAnswers(messages)
    .map((message) => ({ ...message, turns: message.turns.filter((turn) => !turn.internal) }))
    .map(presentBotGroupPageMessage)
  let start = page.length
  for (let bytes = 0; start > 0; start -= 1) {
    bytes += Buffer.byteLength(JSON.stringify(page[start - 1])) + 1
    if (bytes > BOT_GROUP_PAGE_BUDGET && start < page.length) {
      break
    }
  }
  return {
    group,
    messages: page.slice(start),
    hasEarlier:
      start > 0 ||
      (messages.length > 0 &&
        groups.store.roomMessages(groupId, threadId, 1, messages[0].sequence).length > 0),
    // A read that pages replies starts from the newest one.
    ...(includeReplies
      ? { replyCursor: groups.store.roomReplies.latestBotGroupReplyId(groupId, threadId) }
      : {})
  }
}

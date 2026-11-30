// A room's newest post, for its sidebar row, when a member finishes a reply; the owner's send stamps its own.
import {
  botGroupCompletedReply,
  botGroupTurnItems,
  botGroupTurnOperation,
  isBotGroupMemberSession
} from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from './bot-chat-session'
import { runtimeBotGroups } from './bot-group-runtime'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import { groupReplyAlreadyPublished } from '../../shared/bots/bot-group-reply-dedupe'

/** A member's turn `turnId` ended: if it finished with a reply, that reply is the room's newest
 *  post, unless a post saved after the turn ended is newer. */
export async function noteBotGroupMemberReply(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string
): Promise<void> {
  const groups = isBotGroupMemberSession(sessionId) ? runtimeBotGroups(runtime) : null
  const owner = groups?.store.memberOf(sessionId)
  if (!groups || !owner) {
    return
  }
  // Taken before the await: the reply follows every post already stored and precedes any later one,
  // and follows any reply whose turn ended earlier.
  const after = groups.store.messages(owner.group.id, 1)[0]?.sequence ?? 0
  const reply = groups.store.reserveReplyOrder()
  const endedAt = Date.now()
  const host = await requireStructuredHost(runtime)
  // The turn this end names, and the rows that place it: a later turn may have ended since.
  const { snapshot } = await (
    await host.journalReads(sessionId)
  ).operationWindow({ turnIds: [turnId], withoutToolOutput: true })
  const row = snapshot.items.find(
    (item) => item.body.kind === 'turn' && item.body.turnId === turnId
  )
  const ended =
    row?.body.kind === 'turn' && row.body.state !== 'running'
      ? { itemId: row.itemId, completed: row.body.state === 'completed' }
      : null
  const operationId = ended ? botGroupTurnOperation(snapshot, ended.itemId) : null
  // Found by its operation, however far back in the room its post is.
  const message = operationId ? groups.store.operationMessage(operationId) : null
  const turn = message?.turns.find((candidate) => candidate.operationId === operationId)
  if (!operationId || !message || !turn || message.groupId !== owner.group.id) {
    return
  }
  const finished = ended?.completed
    ? botGroupCompletedReply(botGroupTurnItems(snapshot, operationId, turn.workerDispatchIds))
    : null
  // One provider turn can end under several queued operations; only the first quotes its answer.
  const duplicated =
    finished !== null &&
    ended !== null &&
    groupReplyAlreadyPublished(groups.store.messages(owner.group.id, 200), {
      operationId,
      itemId: ended.itemId
    })
  // Saved now, while the chat is open, so later posts never reopen it to quote this reply.
  groups.store.update({
    ...message,
    turns: message.turns.map((candidate) =>
      candidate === turn
        ? {
            ...candidate,
            reply: duplicated ? null : (finished?.text ?? null),
            ...(duplicated || !finished || !ended ? {} : { replyItemId: ended.itemId })
          }
        : candidate
    )
  })
  if (!finished || duplicated) {
    return
  }
  const kept = groups.store.setLatest(
    owner.group.id,
    { authorName: turn.botName, text: finished.text, at: finished.completedAt ?? endedAt },
    { after, reply }
  )
  if (kept) {
    groups.changed(owner.group.id)
  }
  await handOffGroupMentions(groups, message, turn, { full: finished.full, saved: finished.text })
}

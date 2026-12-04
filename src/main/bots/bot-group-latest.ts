// A room's newest post, for its sidebar row, when a member finishes a reply; the owner's send stamps its own.
import {
  botGroupCompletedReply,
  botGroupTurnItems,
  botGroupTurnOperation,
  isBotGroupMemberSession
} from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { requireStructuredHost } from './bot-chat-session'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'
import { handOffGroupMentions } from './bot-group-mention-handoffs'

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
  const intent: BotGroupReplyIntent = {
    sessionId,
    turnId,
    groupId: owner.group.id,
    threadId: owner.threadId,
    after: groups.store.messages(owner.group.id, 1)[0]?.sequence ?? 0,
    reply: groups.store.reserveReplyOrder(),
    endedAt: Date.now()
  }
  const reserved = groups.store.reserveReplyIntent(intent)
  await settleReply(groups, reserved ?? intent, { saved: reserved !== undefined, restoring: false })
  if (reserved) {
    groups.store.deleteReplyIntent(reserved.reply)
  }
}

export async function resumeBotGroupReplies(
  groups: BotGroupRuntime,
  isCurrent: () => boolean
): Promise<void> {
  let afterOrder = 0
  while (isCurrent() && !isHostShuttingDown()) {
    const intents = groups.store.pendingReplyIntents(afterOrder)
    if (intents.length === 0) {
      return
    }
    for (const intent of intents) {
      if (!isCurrent() || isHostShuttingDown()) {
        return
      }
      try {
        await settleReply(groups, intent, { saved: true, restoring: true })
        groups.store.deleteReplyIntent(intent.reply)
      } catch (error) {
        console.warn('[bot-groups] could not recover a reply', error)
      }
      afterOrder = intent.reply
    }
  }
}

async function settleReply(
  groups: BotGroupRuntime,
  { sessionId, turnId, groupId, threadId, after, reply, endedAt }: BotGroupReplyIntent,
  { saved, restoring }: { saved: boolean; restoring: boolean }
): Promise<void> {
  // The turn this end names, and the rows that place it: a later turn may have ended since.
  const read = async () =>
    (await (await requireStructuredHost(groups.runtime)).journalReads(sessionId)).operationWindow({
      turnIds: [turnId],
      withoutToolOutput: true
    })
  const { snapshot } = await read().catch((error: unknown) => {
    if (!saved || isHostShuttingDown()) {
      throw error
    }
    return read()
  })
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
  const turn = message?.turns.find(
    (candidate) => candidate.operationId === operationId && candidate.sessionId === sessionId
  )
  if (
    !operationId ||
    !message ||
    !turn ||
    message.groupId !== groupId ||
    message.threadId !== threadId ||
    (restoring && !message.mailFollowUp)
  ) {
    return
  }
  const finished = ended?.completed
    ? botGroupCompletedReply(botGroupTurnItems(snapshot, operationId, turn.workerDispatchIds))
    : null
  const posted =
    message.mailFollowUp &&
    groups.store.message(message.id, true)?.postedReply?.operationId === operationId
  const place =
    finished && message.mailFollowUp && !posted
      ? { after: groups.store.roomSequence(groupId, threadId, after + 1), reply }
      : null
  let kept = false
  if (!posted) {
    groups.store.transaction(() => {
      const settled = {
        ...message,
        turns: message.turns.map((candidate) =>
          candidate === turn ? { ...candidate, reply: finished?.text ?? null } : candidate
        )
      }
      groups.store.update(settled)
      if (place) {
        groups.store.postReply(settled, place)
      }
      if (finished) {
        kept = groups.store.setLatest(
          groupId,
          { authorName: turn.botName, text: finished.text, at: finished.completedAt ?? endedAt },
          { after, reply }
        )
      }
    })
  }
  if (kept || place) {
    groups.changed(groupId)
  }
  if (finished) {
    await handOffGroupMentions(groups, message, turn, { full: finished.full, saved: finished.text })
  }
}

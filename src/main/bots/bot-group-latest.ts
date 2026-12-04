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
  await settleReply(groups, reserved ?? intent, {
    saved: reserved !== undefined,
    restoring: false
  }).catch((error: unknown) => {
    const isCurrent = replyOwners.get(groups)
    if (reserved && isCurrent) {
      retryBotGroupReplies(groups, isCurrent)
    }
    throw error
  })
  if (reserved) {
    groups.store.deleteReplyIntent(reserved.reply)
  }
}

const retries = new WeakSet<BotGroupRuntime>()
const replyOwners = new WeakMap<BotGroupRuntime, () => boolean>()

function retryBotGroupReplies(groups: BotGroupRuntime, isCurrent: () => boolean): void {
  if (retries.has(groups) || !isCurrent() || isHostShuttingDown()) {
    return
  }
  retries.add(groups)
  setTimeout(() => {
    retries.delete(groups)
    void resumeBotGroupReplies(groups, isCurrent, false).catch(console.warn)
  }, 30_000).unref()
}

export async function resumeBotGroupReplies(
  groups: BotGroupRuntime,
  isCurrent: () => boolean,
  recoverWakes = true
): Promise<void> {
  replyOwners.set(groups, isCurrent)
  let failed = false
  for (const fromWakes of recoverWakes ? [false, true] : [false]) {
    let afterOrder = 0
    while (isCurrent() && !isHostShuttingDown()) {
      const intents = groups.store.pendingReplyIntents(afterOrder, fromWakes)
      if (intents.length === 0) {
        break
      }
      for (const intent of intents) {
        if (!isCurrent() || isHostShuttingDown()) {
          return
        }
        try {
          await settleReply(groups, intent, { saved: true, restoring: true })
          if (!fromWakes) {
            groups.store.deleteReplyIntent(intent.reply)
          }
        } catch (error) {
          failed = true
          console.warn('[bot-groups] could not recover a reply', error)
        }
        afterOrder = intent.reply
      }
    }
  }
  if (failed) {
    retryBotGroupReplies(groups, isCurrent)
  }
}

async function settleReply(
  groups: BotGroupRuntime,
  intent: BotGroupReplyIntent,
  { saved, restoring }: { saved: boolean; restoring: boolean }
): Promise<void> {
  const { sessionId, turnId, groupId, threadId, operationId: wakeOperation } = intent
  let { after, reply, endedAt } = intent
  // The turn this end names, and the rows that place it: a later turn may have ended since.
  const read = async () =>
    (await (await requireStructuredHost(groups.runtime)).journalReads(sessionId)).operationWindow({
      ...(wakeOperation ? { operationIds: [wakeOperation] } : { turnIds: [turnId] }),
      withoutToolOutput: true
    })
  const { snapshot } = await read().catch((error: unknown) => {
    if (!saved || isHostShuttingDown()) {
      throw error
    }
    return read()
  })
  const row = snapshot.items.find(
    (item) =>
      item.body.kind === 'turn' &&
      (wakeOperation
        ? botGroupTurnOperation(snapshot, item.itemId) === wakeOperation
        : item.body.turnId === turnId)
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
  let recovered: BotGroupReplyIntent | undefined
  if (wakeOperation && row?.body.kind === 'turn') {
    endedAt = finished?.completedAt ?? row.observedAt
    after = Math.max(after, groups.store.roomSequence(groupId, threadId, undefined, endedAt))
    reply = groups.store.reserveReplyOrder()
    recovered = groups.store.reserveReplyIntent({
      sessionId,
      turnId: row.body.turnId,
      groupId,
      threadId,
      after,
      reply,
      endedAt
    })
  }
  const place =
    finished && message.mailFollowUp
      ? {
          after: groups.store.roomSequence(groupId, threadId, after + 1),
          reply: wakeOperation ? endedAt : reply
        }
      : null
  let changed = false
  const write = () => {
    const settled = {
      ...message,
      turns: message.turns.map((candidate) =>
        candidate === turn ? { ...candidate, reply: finished?.text ?? null } : candidate
      )
    }
    if (place && !groups.store.postReply(settled, place)) {
      return
    }
    groups.store.update(settled)
    if (finished) {
      changed =
        groups.store.setLatest(
          groupId,
          { authorName: turn.botName, text: finished.text, at: finished.completedAt ?? endedAt },
          { after, reply }
        ) || place !== null
    }
  }
  if (place) {
    groups.store.transaction(write)
  } else {
    write()
  }
  if (changed) {
    groups.changed(groupId)
  }
  if (finished) {
    await handOffGroupMentions(groups, message, turn, { full: finished.full, saved: finished.text })
  }
  if (recovered) {
    groups.store.deleteReplyIntent(recovered.reply)
  }
}

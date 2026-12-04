import { setTimeout as sleep } from 'node:timers/promises'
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

const owners = new WeakMap<BotGroupRuntime, () => boolean>()
const drains = new WeakMap<BotGroupRuntime, { retry: boolean }>()

function current(groups: BotGroupRuntime): boolean {
  return !isHostShuttingDown() && (owners.get(groups)?.() ?? true)
}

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
  const intent: BotGroupReplyIntent = {
    sessionId,
    turnId,
    groupId: owner.group.id,
    threadId: owner.threadId,
    after: groups.store.messages(owner.group.id, 1)[0]?.sequence ?? 0,
    reply: groups.store.reserveReplyOrder(),
    endedAt: Date.now()
  }
  const saved = groups.store.reserveReplyIntent(intent)
  try {
    await settleReply(groups, saved ?? intent, !!saved, false)
    if (saved && current(groups)) {
      groups.store.deleteReplyIntent(saved.reply)
    }
  } catch (error) {
    const owner = owners.get(groups)
    if (saved && owner) {
      void resumeBotGroupReplies(groups, owner, false).catch(console.warn)
    }
    throw error
  }
}

export async function resumeBotGroupReplies(
  groups: BotGroupRuntime,
  isCurrent: () => boolean,
  recoverWakes = true
): Promise<void> {
  owners.set(groups, isCurrent)
  const active = drains.get(groups)
  if (active) {
    active.retry = true
    return
  }
  const drain = { retry: false }
  drains.set(groups, drain)
  try {
    let failed = await drainReplies(groups, false)
    if (recoverWakes) {
      failed = (await drainReplies(groups, true)) || failed
    }
    for (
      let delay = 30_000;
      (failed || drain.retry) && current(groups);
      delay = Math.min(delay * 2, 300_000)
    ) {
      await sleep(delay, undefined, { ref: false })
      drain.retry = false
      failed = await drainReplies(groups, false)
    }
  } finally {
    drains.delete(groups)
  }
}

async function drainReplies(groups: BotGroupRuntime, fromWakes: boolean): Promise<boolean> {
  let afterOrder = 0
  let failed = false
  while (current(groups)) {
    const intents = groups.store.pendingReplyIntents(afterOrder, fromWakes)
    if (intents.length === 0) {
      break
    }
    for (const candidate of intents) {
      if (!current(groups)) {
        return failed
      }
      const intent = fromWakes
        ? groups.store.reserveReplyIntent({ ...candidate, reply: groups.store.reserveReplyOrder() })
        : candidate
      try {
        if (intent) {
          await settleReply(groups, intent, true, true)
          if (current(groups)) {
            groups.store.deleteReplyIntent(intent.reply)
          }
        }
      } catch (error) {
        failed = true
        console.warn('[bot-groups] could not recover a reply', error)
      }
      afterOrder = candidate.reply
    }
  }
  return failed
}

async function settleReply(
  groups: BotGroupRuntime,
  { sessionId, turnId, groupId, threadId, after, reply, endedAt }: BotGroupReplyIntent,
  saved: boolean,
  restoring: boolean
): Promise<void> {
  const wakeOperation = endedAt === 0 ? turnId.slice(5) : undefined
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
  if (row?.body.kind !== 'turn' || row.body.state === 'running' || !current(groups)) {
    return
  }
  const operationId = botGroupTurnOperation(snapshot, row.itemId)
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
  const finished =
    row.body.state === 'completed'
      ? botGroupCompletedReply(botGroupTurnItems(snapshot, operationId, turn.workerDispatchIds))
      : null
  const at = Math.max(1, finished?.completedAt ?? row.observedAt ?? endedAt)
  const anchor =
    finished && message.mailFollowUp
      ? await groups.store.roomReplies.findBotGroupReplyAnchor(groupId, threadId, at, () =>
          current(groups)
        )
      : undefined
  if (!current(groups)) {
    return
  }
  const place =
    anchor === undefined ? null : { after: Math.max(message.sequence, anchor), reply: at }
  let changed = false
  groups.store.transaction(() => {
    const source = place ? groups.store.operationMessage(operationId) : message
    if (
      !source?.turns.some((candidate) => candidate.operationId === operationId) ||
      (place && !groups.store.roomReplies.postBotGroupReply(source, place, finished?.text))
    ) {
      return
    }
    groups.store.update({
      ...source,
      turns: source.turns.map((candidate) =>
        candidate.operationId === operationId
          ? { ...candidate, reply: finished?.text ?? null }
          : candidate
      )
    })
    if (finished) {
      changed =
        groups.store.setLatest(
          groupId,
          { authorName: turn.botName, text: finished.text, at },
          place ?? { after, reply }
        ) || !!place
    }
  })
  if (changed) {
    groups.changed(groupId)
  }
  if (finished) {
    await handOffGroupMentions(groups, message, turn, { full: finished.full, saved: finished.text })
  }
}

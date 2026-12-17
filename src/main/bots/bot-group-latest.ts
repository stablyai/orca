import { setTimeout as sleep } from 'node:timers/promises'
// A room's newest post, for its sidebar row, when a member finishes a reply; the owner's send stamps its own.
import {
  botGroupCompletedReply,
  botGroupTurnEndFields,
  botGroupTurnItems,
  botGroupTurnOperation,
  isBotGroupMemberSession
} from '../../shared/bots/bot-group'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import { botWorkAllowed, botWorkAttempt } from '../runtime/construction/bot-work-allowed'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { isTransientSqliteContention } from '../sqlite/sqlite-read-failure'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { requireStructuredHost } from './bot-chat-session'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import { settleContinuedGroupTurns } from './bot-group-continued-turns'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'

const owners = new WeakMap<BotGroupRuntime, () => boolean>()
const drains = new WeakMap<BotGroupRuntime, { retry: boolean; wakes: boolean }>()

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
  const db = runtime.getOrchestrationDb()
  const saved = groups.store.reserveReplyIntent(intent)
  // Only mail wakes have durable recovery. Keep the original turn and its place across a veto.
  const settle = async (retry: boolean): Promise<void> => {
    const allowed = botWorkAllowed(runtime, () => settle(true))
    const isCurrent = botWorkAttempt(() => current(groups), allowed)
    if (!isCurrent() || db.isClosed) {
      return
    }
    if (retry) {
      if (runtime.getExistingOrchestrationDbForReceipts() !== db) {
        return
      }
      const found = groups.store.memberOf(sessionId)
      if (
        found?.group.id !== intent.groupId ||
        found.threadId !== intent.threadId ||
        found.member.botId !== owner.member.botId
      ) {
        return
      }
    }
    try {
      await settleReply(groups, saved ?? intent, !!saved, false, isCurrent)
      if (saved && isCurrent()) {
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
  return settle(false)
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
    active.wakes ||= recoverWakes
    return
  }
  const drain = { retry: true, wakes: recoverWakes }
  drains.set(groups, drain)
  try {
    let delay = 30_000
    while (drain.retry && current(groups)) {
      const wakes = drain.wakes
      drain.retry = drain.wakes = false
      try {
        for (const discover of wakes ? [false, true] : [false]) {
          const failed = await drainReplies(groups, discover)
          drain.retry ||= failed
        }
      } catch (error) {
        if (!isTransientSqliteContention(error)) {
          throw error
        }
        drain.retry = true
        drain.wakes ||= wakes
        console.warn('[bot-groups] could not drain reply recovery', error)
      }
      if (drain.retry && current(groups)) {
        await sleep(delay, undefined, { ref: false })
        delay = Math.min(delay * 2, 300_000)
      }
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
    if (!intents.length) {
      return failed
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
          const isCurrent = botWorkAttempt(() => current(groups))
          await settleReply(groups, intent, true, true, isCurrent)
          if (isCurrent()) {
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
  intent: BotGroupReplyIntent,
  saved: boolean,
  restoring: boolean,
  isCurrent: () => boolean
): Promise<void> {
  const { sessionId, turnId, groupId, threadId, after, reply, endedAt } = intent
  const wakeOperation = endedAt === 0 ? turnId.slice(5) : undefined
  // The turn this end names, and the rows that place it: a later turn may have ended since.
  const read = async () => {
    const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
    return (await host.journalReads(sessionId)).operationWindow({
      ...(wakeOperation ? { operationIds: [wakeOperation] } : { turnIds: [turnId] }),
      withoutToolOutput: true
    })
  }
  const { snapshot } = await read().catch((error: unknown) => {
    if (!isCurrent() || !saved) {
      throw error
    }
    return read()
  })
  if (!isCurrent()) {
    return
  }
  const row = snapshot.items.find(
    (item) =>
      item.body.kind === 'turn' &&
      (wakeOperation
        ? botGroupTurnOperation(snapshot, item.itemId) === wakeOperation
        : item.body.turnId === turnId)
  )
  const ended =
    row?.body.kind === 'turn' && row.body.state !== 'running'
      ? {
          itemId: row.itemId,
          completed: row.body.state === 'completed',
          turnId: row.body.turnId,
          ...botGroupTurnEndFields(row.body)
        }
      : null
  // A person post that joined a turn a person's post opened takes its reply from there on.
  const takesOver = botGroupRoomTakesOver(groups, { groupId, threadId })
  const operationId = ended
    ? botGroupTurnOperation(snapshot, ended.itemId, undefined, takesOver)
    : null
  // Found by its operation, however far back in the room its post is.
  const message = operationId ? groups.store.operationMessage(operationId) : null
  const turn = message?.turns.find(
    (candidate) => candidate.operationId === operationId && candidate.sessionId === sessionId
  )
  if (
    !operationId ||
    !ended ||
    !message ||
    !turn ||
    message.groupId !== groupId ||
    message.threadId !== threadId ||
    (restoring && !message.mailFollowUp)
  ) {
    return
  }
  const rawFinished = ended.completed
    ? botGroupCompletedReply(
        botGroupTurnItems(snapshot, operationId, turn.workerDispatchIds, takesOver)
      )
    : null
  // Guard quiet wakes so a NO_REPLY marker is never saved as visible reply text when rows age out.
  const finished = rawFinished && !isQuietBotResult(rawFinished.text) ? rawFinished : null
  const at = Math.max(1, finished?.completedAt ?? row?.observedAt ?? endedAt)
  const anchor =
    finished && message.mailFollowUp
      ? await groups.store.roomReplies.findBotGroupReplyAnchor(groupId, threadId, at, isCurrent)
      : undefined
  if (!isCurrent()) {
    return
  }
  const place =
    anchor === undefined
      ? null
      : { after: Math.max(message.sequence, anchor), reply: at, tie: reply }
  const nextReply = finished?.text ?? null
  let changed = false
  groups.store.transaction(() => {
    changed =
      settleContinuedGroupTurns(groups, snapshot, ended.itemId, sessionId, takesOver) || changed
    const source = groups.store.operationMessage(operationId)
    const currentTurn = source?.turns.find((candidate) => candidate.operationId === operationId)
    if (!source || !currentTurn) {
      return
    }
    if (place && wakeOperation) {
      // Rollback reads this same intent by its native turn after the settled wake is gone.
      const promoted = { ...intent, after: place.after, endedAt: at }
      groups.store.reserveReplyIntent(promoted, ended.turnId)
    }
    const nextTurn = {
      ...currentTurn,
      reply: nextReply,
      ...(ended.outcome !== undefined ? { outcome: ended.outcome } : {}),
      ...(ended.durationMs !== undefined ? { durationMs: ended.durationMs } : {})
    }
    const updated = {
      ...source,
      turns: source.turns.map((candidate) =>
        candidate.operationId === operationId ? nextTurn : candidate
      )
    }
    if (place && !groups.store.roomReplies.postBotGroupReply(updated, place, finished?.text)) {
      return
    }
    if (
      currentTurn.reply !== nextTurn.reply ||
      currentTurn.outcome !== nextTurn.outcome ||
      currentTurn.durationMs !== nextTurn.durationMs
    ) {
      groups.store.update(updated)
      changed = true
    }
    if (finished) {
      const latest = { authorName: turn.botName, text: finished.text, at }
      changed =
        groups.store.setLatest(groupId, latest, place ?? { after, reply }) || !!place || changed
    }
  })
  if (changed) {
    groups.changed(groupId)
  }
  if (finished) {
    await handOffGroupMentions(groups, message, turn, finished, isCurrent)
  }
}

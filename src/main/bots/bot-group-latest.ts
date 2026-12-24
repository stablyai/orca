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
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { botGroupAnsweredOperation } from '../../shared/bots/bot-group-turn-operations'
import { requireStructuredHost } from './bot-chat-session'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'
import {
  isGroupStorageBusy,
  reserveLiveReply,
  type ReplyOwnerVerified
} from './bot-group-write-retry'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import { settleContinuedGroupTurns } from './bot-group-continued-turns'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import { postWokenGroupReply, readAgainIfCurrent, wokenTurnAnswered } from './bot-group-woken-reply'

const owners = new WeakMap<BotGroupRuntime, () => boolean>()
const drains = new WeakMap<BotGroupRuntime, { retry: boolean; wakes: boolean }>()
/** Turns whose own call still waits for `placed`; recovery leaves their replies to it. */
const unplaced = new WeakMap<BotGroupRuntime, Set<string>>()
const turnKey = (sessionId: string, turnId: string) => JSON.stringify([sessionId, turnId])

function current(groups: BotGroupRuntime): boolean {
  return !isHostShuttingDown() && (owners.get(groups)?.() ?? true)
}

/** A member's turn `turnId` ended: if it finished with a reply, that reply is the room's newest
 *  post, unless a post saved after the turn ended is newer. Its place is kept from now; it is saved
 *  once `placed` says which post it answers. */
export async function noteBotGroupMemberReply(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  verified?: ReplyOwnerVerified,
  placed?: Promise<void>
): Promise<void> {
  if (!isBotGroupMemberSession(sessionId)) {
    return
  }
  const groups = runtimeBotGroups(runtime)
  const waiting = unplaced.get(groups) ?? new Set()
  const turn = turnKey(sessionId, turnId)
  if (placed) {
    // Before the intent is saved: from then on recovery can read it.
    unplaced.set(groups, waiting.add(turn))
  }
  let intent: BotGroupReplyIntent | undefined
  try {
    intent = await reserveLiveReply(groups, sessionId, turnId, verified)
    if (!intent) {
      return
    }
    await placed
  } finally {
    waiting.delete(turn)
  }
  const settle = async (retry: boolean): Promise<void> => {
    const allowed = botWorkAllowed(runtime, () => settle(true))
    const isCurrent = botWorkAttempt(() => current(groups) && groups.ownsDatabase(), allowed)
    if (!isCurrent()) {
      return
    }
    try {
      if (retry && groups.db.readBotGroupRecord(intent.groupId) === 'unreadable') {
        return
      }
      await settleReply(groups, intent, retry, isCurrent)
      if (isCurrent()) {
        groups.store.deleteReplyIntent(intent.reply)
      }
    } catch (error) {
      const owner = owners.get(groups)
      if (owner) {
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
        if (!isGroupStorageBusy(error)) {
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
      afterOrder = candidate.reply
      if (
        unplaced.get(groups)?.has(turnKey(candidate.sessionId, candidate.turnId)) ||
        groups.pendingHomes.has(candidate.groupId) ||
        groups.db.readBotGroupRecord(candidate.groupId) === 'unreadable'
      ) {
        continue
      }
      const intent = fromWakes
        ? groups.store.reserveReplyIntent({ ...candidate, reply: groups.store.reserveReplyOrder() })
        : candidate
      try {
        if (intent) {
          const isCurrent = botWorkAttempt(() => current(groups))
          await settleReply(groups, intent, true, isCurrent)
          if (isCurrent()) {
            groups.store.deleteReplyIntent(intent.reply)
          }
        }
      } catch (error) {
        failed = true
        console.warn('[bot-groups] could not recover a reply', error)
      }
    }
  }
  return failed
}

async function settleReply(
  groups: BotGroupRuntime,
  intent: BotGroupReplyIntent,
  restoring: boolean,
  isCurrent: () => boolean
): Promise<void> {
  const { sessionId, turnId, groupId, threadId, after, reply, endedAt } = intent
  const owner = restoring ? groups.store.memberOf(sessionId) : null
  if (restoring && (owner?.group.id !== groupId || owner.threadId !== threadId)) {
    return
  }
  const wakeOperation = endedAt === 0 ? turnId.slice(5) : undefined
  // The turn this end names, and the rows that place it: a later turn may have ended since.
  const read = async () => {
    const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
    return (await host.journalReads(sessionId)).operationWindow({
      ...(wakeOperation ? { operationIds: [wakeOperation] } : { turnIds: [turnId] }),
      // The post a cut answer belongs to can be a few of Orca's own turns back.
      latestTurns: 6,
      withoutToolOutput: true
    })
  }
  const { snapshot } = await readAgainIfCurrent(read, isCurrent)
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
  const operationId = ended ? botGroupAnsweredOperation(snapshot, ended.itemId, takesOver) : null
  const woken =
    ended && !wakeOperation ? wokenTurnAnswered(snapshot, ended.itemId, takesOver) : null
  if (ended && woken) {
    // No send opened it: the member woke on its own, and its reply before any person's post steered
    // in gets a room line of its own; each such post answers from its own row on, as below. Orca's
    // continue of such a turn no post took over goes on in that same line.
    await postWokenGroupReply(groups, intent, snapshot, woken, ended, takesOver, isCurrent)
    if (!operationId || !isCurrent()) {
      return
    }
  }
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
    turn.revoked ||
    (owner && owner.member.botId !== turn.botId) ||
    (wakeOperation && !message.mailFollowUp)
  ) {
    return
  }
  const answer = botGroupTurnItems(snapshot, operationId, turn.workerDispatchIds, takesOver)
  // Orca may have carried this answer on in a later turn, whose own end saves it.
  const endsHere = answer.find((item) => item.body.kind === 'turn')?.itemId === ended.itemId
  const rawFinished = ended.completed && endsHere ? botGroupCompletedReply(answer) : null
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
    if (!endsHere) {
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
      // After the woken line's reply this same end placed at `{ after, reply }`, read again or not.
      const order = place ?? (woken ? { after, reply, tie: 1 } : { after, reply })
      changed = groups.store.setLatest(groupId, latest, order) || !!place || changed
    }
  })
  if (changed) {
    groups.changed(groupId)
  }
  if (finished) {
    await handOffGroupMentions(groups, message, turn, finished, isCurrent)
  }
}

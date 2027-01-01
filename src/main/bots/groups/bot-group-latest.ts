import { setTimeout as sleep } from 'node:timers/promises'
// A room's newest post, for its sidebar row, when a member finishes a reply; the owner's send stamps its own.
import {
  botGroupCompletedReply,
  botGroupTurnEndFields,
  botGroupTurnItems,
  isBotGroupMemberSession,
  type BotGroupMessage
} from '#shared/bots/groups/bot-group'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { botWorkAllowed, botWorkAttempt } from '../../runtime/construction/bot-work-allowed'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotGroupReplyIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import { botGroupAnsweredOperation } from '#shared/bots/groups/bot-group-turn-operations'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'
import {
  isGroupStorageBusy,
  reserveLiveReply,
  type ReplyOwnerVerified
} from './bot-group-write-retry'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import { rootOf } from './bot-group-mail-root'
import { advanceGroupOrchestration, isOrchestratedGroupTurn } from './bot-group-orchestration'
import {
  settleContinuedGroupTurns,
  type SettledContinuedGroupTurn
} from './bot-group-continued-turns'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import { saveGroupTurnEnd } from './bot-group-late-answer'
import { noteLostGroupEnds } from './bot-group-lost-ends'
import { postWokenGroupReply } from './bot-group-woken-reply'

const owners = new WeakMap<BotGroupRuntime, () => boolean>()
const drains = new WeakMap<BotGroupRuntime, { retry: boolean; lost: boolean }>()
/** Turns whose own call still waits for `placed`; recovery leaves their replies to it. */
const unplaced = new WeakMap<BotGroupRuntime, Set<string>>()
const turnKey = (sessionId: string, turnId: string) => JSON.stringify([sessionId, turnId])

function current(groups: BotGroupRuntime): boolean {
  return !isHostShuttingDown() && (owners.get(groups)?.() ?? true)
}

/** A member's turn `turnId` ended: its end is saved where the room then stands, once `placed` says
 *  which post it answers. */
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
      if (
        retry &&
        groups.db.botGroups.records.readBotGroupRecord(intent.groupId) === 'unreadable'
      ) {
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
  findLost = true
): Promise<void> {
  owners.set(groups, isCurrent)
  const active = drains.get(groups)
  if (active) {
    active.retry = true
    active.lost ||= findLost
    return
  }
  const drain = { retry: true, lost: findLost }
  drains.set(groups, drain)
  try {
    let delay = 30_000
    while (drain.retry && current(groups)) {
      const { lost } = drain
      drain.retry = drain.lost = false
      try {
        if (lost) {
          await noteLostGroupEnds(
            groups,
            () => current(groups),
            () => drainReplies(groups)
          )
        }
        // Always drains: a save may have asked for a retry meanwhile.
        const failed = await drainReplies(groups)
        drain.retry ||= failed
      } catch (error) {
        if (!isGroupStorageBusy(error)) {
          throw error
        }
        drain.retry = true
        drain.lost ||= lost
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

async function drainReplies(groups: BotGroupRuntime): Promise<boolean> {
  let afterOrder = 0
  let failed = false
  while (current(groups)) {
    const intents = groups.store.pendingReplyIntents(afterOrder)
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
        groups.db.botGroups.records.readBotGroupRecord(candidate.groupId) === 'unreadable'
      ) {
        continue
      }
      try {
        const isCurrent = botWorkAttempt(() => current(groups))
        await settleReply(groups, candidate, true, isCurrent)
        if (isCurrent()) {
          groups.store.deleteReplyIntent(candidate.reply)
        }
      } catch (error) {
        failed = true
        console.warn('[bot-groups] could not recover a reply', error)
      }
    }
  }
  return failed
}

/** In the room's queue, so a post being sent and this end each see the other whole. */
async function settleReply(...end: Parameters<typeof saveEnd>): Promise<void> {
  const [groups, { groupId }] = end
  const handOff = await runKeyedSerializedOperation(groups.queues, groupId, () => saveEnd(...end))
  await handOff?.()
}

async function saveEnd(
  groups: BotGroupRuntime,
  intent: BotGroupReplyIntent,
  restoring: boolean,
  isCurrent: () => boolean
): Promise<(() => Promise<void>) | undefined> {
  const { sessionId, turnId, groupId, threadId, after, reply, endedAt } = intent
  const owner = restoring ? groups.store.memberOf(sessionId) : null
  if (restoring && (owner?.group.id !== groupId || owner.threadId !== threadId)) {
    return
  }
  // The turn this end names, and the rows that place it: a later turn may have ended since.
  const read = async () => {
    const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
    return (await host.journalReads(sessionId)).operationWindow({
      caller: 'bot-group-latest',
      includeUnansweredHistory: true,
      turnIds: [turnId],
      // The post a cut answer belongs to can be a few of Orca's own turns back.
      latestTurns: 6,
      withoutToolOutput: true
    })
  }
  const { snapshot } = await read().catch((error: unknown) => {
    if (!isCurrent()) {
      throw error
    }
    return read()
  })
  if (!isCurrent()) {
    return
  }
  const row = snapshot.items.find(
    (item) => item.body.kind === 'turn' && item.body.turnId === turnId
  )
  const ended =
    row?.body.kind === 'turn' && row.body.state !== 'running'
      ? {
          itemId: row.itemId,
          completed: row.body.state === 'completed',
          ...botGroupTurnEndFields(row)
        }
      : null
  // A person post that joined a turn a person's post opened takes its reply from there on.
  const takesOver = botGroupRoomTakesOver(groups, { groupId, threadId })
  const operationId = ended ? botGroupAnsweredOperation(snapshot, ended.itemId, takesOver) : null
  if (ended && !operationId) {
    return postWokenGroupReply(groups, intent, snapshot, ended, isCurrent)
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
    (owner && owner.member.botId !== turn.botId)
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
  if (!isCurrent()) {
    return
  }
  const nextReply = finished?.text ?? null
  let changed = false
  let saved: BotGroupMessage | undefined
  const continuedOrchestrated: SettledContinuedGroupTurn[] = []
  groups.store.transaction(() => {
    changed =
      settleContinuedGroupTurns(groups, snapshot, ended.itemId, sessionId, takesOver, (entry) => {
        const entryRoot = groups.store.message(rootOf(entry.message).rootRequestId)
        if (isOrchestratedGroupTurn(entryRoot, entry.message, entry.turn)) {
          continuedOrchestrated.push(entry)
        }
      }) || changed
    const source = groups.store.operationMessage(operationId)
    const currentTurn = source?.turns.find((candidate) => candidate.operationId === operationId)
    if (!source || !currentTurn || !endsHere) {
      return
    }
    const nextTurn = {
      ...currentTurn,
      reply: nextReply,
      ...(ended.outcome !== undefined ? { outcome: ended.outcome } : {}),
      ...(ended.durationMs !== undefined ? { durationMs: ended.durationMs } : {}),
      ...(ended.endedAt !== undefined ? { endedAt: ended.endedAt } : {})
    }
    saved = source
    if (
      currentTurn.reply !== nextTurn.reply ||
      currentTurn.outcome !== nextTurn.outcome ||
      currentTurn.durationMs !== nextTurn.durationMs
    ) {
      saved = saveGroupTurnEnd(groups, source, nextTurn, at)
      changed = true
    }
    if (finished) {
      const latest = { authorName: turn.botName, text: finished.text, at }
      const order = saved.sequence > source.sequence ? { post: saved.sequence } : { after, reply }
      changed = groups.store.setLatest(groupId, latest, order) || changed
    }
  })
  if (changed) {
    groups.changed(groupId)
  }
  const holder = saved
  const holderIsOrchestrated = Boolean(
    holder &&
    isOrchestratedGroupTurn(groups.store.message(rootOf(holder).rootRequestId), holder, turn)
  )
  if (holderIsOrchestrated || continuedOrchestrated.length > 0) {
    return async () => {
      for (const entry of continuedOrchestrated) {
        const entryOutcome = entry.outcome ?? (entry.reply ? 'success' : 'error')
        await advanceGroupOrchestration(
          groups,
          entry.message.id,
          entry.turn,
          entryOutcome,
          entry.reply,
          isCurrent
        )
      }
      if (holder && holderIsOrchestrated) {
        const outcome = ended.outcome ?? (finished ? 'success' : 'error')
        await advanceGroupOrchestration(groups, holder.id, turn, outcome, finished, isCurrent)
      } else if (finished && holder) {
        await handOffGroupMentions(groups, holder, turn, finished, isCurrent)
      }
    }
  }
  return finished && holder
    ? () => handOffGroupMentions(groups, holder, turn, finished, isCurrent)
    : undefined
}

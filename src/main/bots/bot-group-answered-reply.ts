// Saves a member's answer to the post its ended turn runs.
import { botGroupCompletedReply, botGroupTurnItems } from '../../shared/bots/bot-group'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import type { BotGroupTakesOver, GroupJournal } from '../../shared/bots/bot-group-turn-takeovers'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { settleContinuedGroupTurns } from './bot-group-continued-turns'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { WokenTurnEnd } from './bot-group-woken-reply'

/** Saves the answer the ended turn gave to the post it runs, where that post is still its own. */
export async function saveAnsweredReply(
  groups: BotGroupRuntime,
  intent: BotGroupReplyIntent,
  answered: {
    snapshot: GroupJournal
    row: GroupJournal['items'][number] | undefined
    ended: WokenTurnEnd | null
    takesOver: BotGroupTakesOver
    operationId: string | null
    woken: string | null
    wakeOperation: string | undefined
    owner: ReturnType<BotGroupRuntime['store']['memberOf']>
    isCurrent: () => boolean
  }
): Promise<void> {
  const { snapshot, row, ended, takesOver, operationId, woken, wakeOperation, owner, isCurrent } =
    answered
  const { sessionId, groupId, threadId, after, reply, endedAt } = intent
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

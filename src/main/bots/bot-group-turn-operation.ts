import { botGroupLatestOperation, botGroupTurnOperation } from '../../shared/bots/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotGroupTakesOver } from '../../shared/bots/bot-group-turn-takeovers'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'

/** The group operation one of a member's turns runs, owned by that member, or null. */
export async function turnGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string
): Promise<string | null> {
  return (await readTurnGroupOperation(groups, sessionId, reads, turnItemId, 'room')).operationId
}

/** As `turnGroupOperation`, passing over every post steered into a turn no message opened: where an
 *  answer showed before such a post could take a turn over. */
export async function unsteeredGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string
): Promise<string | null> {
  return (await readTurnGroupOperation(groups, sessionId, reads, turnItemId, 'unsteered'))
    .operationId
}

/** As `turnGroupOperation`, for what the member sends from the turn now (mail, a worker, an
 *  answer): in a turn no message opened, the newest person post steered in so far takes it over
 *  (`wokenSteer`). The woken turn's own room line still hangs under the request before it. */
export function sendingGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string
): Promise<{ operationId: string | null; wokenSteer: boolean }> {
  return readTurnGroupOperation(groups, sessionId, reads, turnItemId, 'sending')
}

async function readTurnGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string,
  use: 'room' | 'sending' | 'unsteered'
): Promise<{ operationId: string | null; wokenSteer: boolean }> {
  const owner = groups.store.memberOf(sessionId)
  if (!owner) {
    return { operationId: null, wokenSteer: false }
  }
  // Attribution walks back from the turn, so the window ends where the turn after it opens: its cost
  // never grows with what the chat ran since. It holds the turn before, the room turn a wake follows.
  const { snapshot } = await reads.operationWindow({
    itemIds: [turnItemId],
    throughAnchoredTurns: true,
    turnShape: true
  })
  const takesOver = botGroupRoomTakesOver(groups, {
    groupId: owner.group.id,
    threadId: owner.threadId
  })
  const owned = (operationId: string | null) =>
    operationId !== null &&
    groups.store
      .operationMessage(operationId)
      ?.turns.some((turn) => turn.operationId === operationId && turn.sessionId === sessionId) ===
      true
  // A turn no message opened has no opener of its own; a person post steered into it answers from
  // its row on, so what the turn sends after that row serves that post.
  const steer =
    use === 'sending' && !botGroupTurnOperation(snapshot, turnItemId)
      ? botGroupTurnOperation(snapshot, turnItemId, undefined, takesOver)
      : null
  if (owned(steer)) {
    return { operationId: steer, wokenSteer: true }
  }
  const wokenSteers = use !== 'unsteered'
  const operationId =
    botGroupLatestOperation(snapshot, turnItemId, takesOver, undefined, wokenSteers) ??
    (await wokenTurnOperation(reads, turnItemId, takesOver, wokenSteers))
  return { operationId: owned(operationId) ? operationId : null, wokenSteer: false }
}

/** For a turn no send opened (a background task's end woke the member), the operation of the
 *  newest earlier turn any send opened, room or not (the caller's ownership check rejects the
 *  rest), widening the read over the newest turns until one did. */
export async function wokenTurnOperation(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string,
  takesOver?: BotGroupTakesOver,
  wokenSteers?: boolean
): Promise<string | null> {
  for (let newestTurns = 8; ; newestTurns *= 4) {
    const { snapshot, complete } = await reads.operationWindow({
      latestTurns: newestTurns,
      turnShape: true
    })
    const operationId = botGroupLatestOperation(
      snapshot,
      turnItemId,
      takesOver,
      undefined,
      wokenSteers
    )
    // A window of the newest turns that lacks the turn never proves it: the live turn is always in
    // it, and a sending turn a later one followed goes unproven rather than read from the whole chat.
    if (operationId || complete || !snapshot.items.some((item) => item.itemId === turnItemId)) {
      return operationId
    }
  }
}

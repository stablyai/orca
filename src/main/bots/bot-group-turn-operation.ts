import { botGroupLatestOperation } from '../../shared/bots/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotGroupTakesOver } from '../../shared/bots/bot-group-turn-takeovers'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'

/** The group operation one of a member's turns runs, owned by that member, or null. */
export async function turnGroupOperation(
  groups: Pick<BotGroupRuntime, 'store'>,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string
): Promise<string | null> {
  const owner = groups.store.memberOf(sessionId)
  if (!owner) {
    return null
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
  const operationId =
    botGroupLatestOperation(snapshot, turnItemId, takesOver) ??
    (await wokenTurnOperation(reads, turnItemId, takesOver))
  const owned = operationId
    ? groups.store
        .operationMessage(operationId)
        ?.turns.some((turn) => turn.operationId === operationId && turn.sessionId === sessionId)
    : false
  return owned ? operationId : null
}

/** The operation whose request a member's turn serves, of the one that opened it and the one it runs
 *  (`turnGroupOperation`): mail keeps its request, and a person's post steered into another person's
 *  post supplies the new instruction. */
export function servedGroupOperation(
  groups: Pick<BotGroupRuntime, 'store'>,
  room: Parameters<typeof botGroupRoomTakesOver>[1],
  opened: string | null,
  running: string | null
): string | null {
  const person = botGroupRoomTakesOver(groups, room)
  const joined = opened && running && running !== opened && person(opened) && person(running)
  return joined ? running : opened
}

/** For a turn no send opened (a background task's end woke the member), the operation of the
 *  newest earlier turn any send opened, room or not (the caller's ownership check rejects the
 *  rest), widening the read over the newest turns until one did. */
export async function wokenTurnOperation(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string,
  takesOver?: BotGroupTakesOver
): Promise<string | null> {
  for (let newestTurns = 8; ; newestTurns *= 4) {
    const { snapshot, complete } = await reads.operationWindow({
      latestTurns: newestTurns,
      turnShape: true
    })
    const operationId = botGroupLatestOperation(snapshot, turnItemId, takesOver)
    // A window of the newest turns that lacks the turn never proves it: the live turn is always in
    // it, and a sending turn a later one followed goes unproven rather than read from the whole chat.
    if (operationId || complete || !snapshot.items.some((item) => item.itemId === turnItemId)) {
      return operationId
    }
  }
}

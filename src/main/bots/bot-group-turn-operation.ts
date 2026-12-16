import { botGroupLatestOperation, type BotGroupMessage } from '../../shared/bots/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotGroupTakesOver } from '../../shared/bots/bot-group-turn-takeovers'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'

export function groupOperationLookup(groups: BotGroupRuntime) {
  const known = new Map<string, BotGroupMessage | null>()
  return (id: string) => {
    let message = known.get(id)
    if (message === undefined) {
      message = groups.store.operationMessage(id)
      known.set(id, message)
    }
    return message
  }
}

/** The group operation one of a member's turns runs, owned by that member, or null. */
export async function turnGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string,
  operationMessage = groupOperationLookup(groups)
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
  const takesOver = botGroupRoomTakesOver(
    groups,
    {
      groupId: owner.group.id,
      threadId: owner.threadId
    },
    false,
    operationMessage
  )
  const operationId =
    botGroupLatestOperation(snapshot, turnItemId, takesOver, operationMessage) ??
    (await wokenTurnOperation(reads, turnItemId, takesOver, operationMessage))
  const owned = operationId
    ? operationMessage(operationId)?.turns.some(
        (turn) => turn.operationId === operationId && turn.sessionId === sessionId
      )
    : false
  return owned ? operationId : null
}

/** For a turn no send opened (a background task's end woke the member), the operation of the
 *  newest earlier turn any send opened, room or not (the caller's ownership check rejects the
 *  rest), widening the read over the newest turns until one did. */
export async function wokenTurnOperation(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string,
  takesOver?: BotGroupTakesOver,
  operationMessage?: ReturnType<typeof groupOperationLookup>
): Promise<string | null> {
  for (let newestTurns = 8; ; newestTurns *= 4) {
    const { snapshot, complete } = await reads.operationWindow({
      latestTurns: newestTurns,
      turnShape: true
    })
    const operationId = botGroupLatestOperation(snapshot, turnItemId, takesOver, operationMessage)
    // A window of the newest turns that lacks the turn never proves it: the live turn is always in
    // it, and a sending turn a later one followed goes unproven rather than read from the whole chat.
    if (operationId || complete || !snapshot.items.some((item) => item.itemId === turnItemId)) {
      return operationId
    }
  }
}

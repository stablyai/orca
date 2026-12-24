import { botGroupCompletedReply, botGroupTurnEndFields } from '../../shared/bots/bot-group'
import { indexBotGroupTurnStretches } from '../../shared/bots/bot-group-journal'
import { botGroupTurnContinued } from '../../shared/bots/bot-group-turn-operations'
import type { BotGroupTakesOver } from '../../shared/bots/bot-group-turn-takeovers'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import type { BotGroupRuntime } from './bot-group-runtime'
import { newestRoomSequence, placeGroupReply } from './bot-group-reply-place'

type TurnSnapshot = Parameters<typeof botGroupTurnContinued>[0]

/** Saves the end of each earlier post a later person post took this turn over from: what it said
 *  before the next post joined, and which post went on. Call inside the store's transaction. */
export function settleContinuedGroupTurns(
  groups: Pick<BotGroupRuntime, 'store'>,
  snapshot: TurnSnapshot,
  turnItemId: string,
  sessionId: string,
  takesOver: BotGroupTakesOver
): boolean {
  const previous = botGroupTurnContinued(snapshot, turnItemId, takesOver)
  if (!previous.length) {
    return false
  }
  const read = indexBotGroupTurnStretches(snapshot, takesOver)
  let changed = false
  for (const operationId of previous) {
    const message = groups.store.operationMessage(operationId)
    const turn = message?.turns.find(
      (candidate) => candidate.operationId === operationId && candidate.sessionId === sessionId
    )
    if (!message || !turn || turn.continuedBy !== undefined) {
      continue
    }
    const { items: rows, continuedBy } = read(operationId, turn.workerDispatchIds)
    const row = rows.find((item) => item.body.kind === 'turn')
    const said = botGroupCompletedReply(rows)?.text ?? null
    const settled = {
      ...turn,
      reply: said && !isQuietBotResult(said) ? said : null,
      continuedBy,
      ...(row?.body.kind === 'turn' ? botGroupTurnEndFields(row.body) : {})
    }
    groups.store.update({
      ...message,
      turns: message.turns.map((candidate) =>
        candidate.operationId === operationId ? settled : candidate
      )
    })
    const next = continuedBy && settled.reply ? groups.store.operationMessage(continuedBy) : null
    if (next) {
      // What it said until that post joined stands right above it.
      const after = newestRoomSequence(groups, next, next.sequence)
      placeGroupReply(groups, message, settled, { after, reply: Math.max(1, next.createdAt) })
    }
    changed = true
  }
  return changed
}

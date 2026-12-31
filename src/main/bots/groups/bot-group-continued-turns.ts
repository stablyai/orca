import { botGroupCompletedReply, botGroupTurnEndFields } from '#shared/bots/groups/bot-group'
import { indexBotGroupTurnStretches } from '#shared/bots/groups/bot-group-journal'
import { botGroupTurnContinued } from '#shared/bots/groups/bot-group-turn-operations'
import {
  botGroupSendOperation,
  type BotGroupTakesOver
} from '#shared/bots/groups/bot-group-turn-takeovers'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { groupTurnRanOn } from './bot-group-turn-agent'
import type { BotGroupRuntime } from './bot-group-runtime'

type TurnSnapshot = Parameters<typeof botGroupTurnContinued>[0]

/** Saves the end of each other operation this ended turn worked on. A post a later person post took
 *  the turn over from saves what it said before that and which post went on; mail that joined the
 *  turn saves that the opener keeps it. Call inside the store's transaction. */
export function settleContinuedGroupTurns(
  groups: Pick<BotGroupRuntime, 'store'>,
  snapshot: TurnSnapshot,
  turnItemId: string,
  sessionId: string,
  takesOver: BotGroupTakesOver
): boolean {
  const operations = new Set([
    ...botGroupTurnContinued(snapshot, turnItemId, takesOver),
    ...snapshot.submissions
      .filter(
        ({ answeredInTurn, dispatchState }) =>
          dispatchState === 'accepted' &&
          answeredInTurn?.via === 'steer' &&
          answeredInTurn.turnItemId === turnItemId
      )
      .map(botGroupSendOperation)
  ])
  if (!operations.size) {
    return false
  }
  const read = indexBotGroupTurnStretches(snapshot, takesOver)
  let changed = false
  for (const operationId of operations) {
    const message = groups.store.operationMessage(operationId)
    const turn = message?.turns.find(
      (candidate) => candidate.operationId === operationId && candidate.sessionId === sessionId
    )
    if (!message || !turn || turn.continuedBy !== undefined || turn.openerKeepsTurn) {
      continue
    }
    const { items: rows, continuedBy, openerKeepsTurn } = read(operationId, turn.workerDispatchIds)
    // The post that has the turn now saves its own end.
    if (!continuedBy && !openerKeepsTurn) {
      continue
    }
    const row = rows.find((item) => item.body.kind === 'turn')
    const said = botGroupCompletedReply(rows)?.text ?? null
    const end = row ? botGroupTurnEndFields(row) : {}
    const settled = {
      ...turn,
      agent: groupTurnRanOn(snapshot.items, turnItemId) ?? turn.agent,
      reply: said && !isQuietBotResult(said) ? said : null,
      ...(openerKeepsTurn ? { openerKeepsTurn, endedAt: end.endedAt } : { continuedBy, ...end })
    }
    groups.store.update({
      ...message,
      turns: message.turns.map((candidate) =>
        candidate.operationId === operationId ? settled : candidate
      )
    })
    changed = true
  }
  return changed
}

// Changes a person makes who has the bot, which they may also ask it for in chat.
import type { Bot } from '#shared/bot-types'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { botHomeOpenable } from '#shared/bots/chats/bot-home-of'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { turnActsForOwner, type BotActingTurn } from '../../../../../bots/access/bot-request-asker'
import { botUpdateChangeOriginOf } from '../../../callers/rpc-change-origin'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { readBotTurn } from '../../orchestration/messaging/bot-turn-read'

/** Whether the turn answers a message its owner wrote, or, for `shared`, a teammate it is shared with
 *  wrote in Orca: never one from anyone else, another agent, an automation or a worker's report. */
export function turnAskedByOwner(turn: BotActingTurn, shared: Pick<Bot, 'shares'> | null): boolean {
  if (
    turn.rootItemId === null ||
    turn.readBack ||
    turn.automationRun ||
    turn.sentByAgentCli ||
    turn.requestIds.length > 0
  ) {
    return false
  }
  return (
    turnActsForOwner(turn) ||
    (shared !== null &&
      turn.typedByUnnamed !== true &&
      turn.askers.length > 0 &&
      turn.askers.every(
        (asker) =>
          actsForOwner([asker]) ||
          (asker.kind === 'person' &&
            asker.source === 'orca' &&
            botHomeOpenable(shared, { accountId: asker.userId }))
      ))
  )
}

/** Passes a person's Orca, a terminal on this computer, and a bot's chat while `turnAskedByOwner`. */
export async function ownersRequestOnly(
  context: RpcContext,
  refusal: string,
  { botToken, shared = null }: { botToken?: string; shared?: Pick<Bot, 'shares'> | null } = {}
): Promise<void> {
  if (!isAgentRpcCaller(context.caller)) {
    return
  }
  const { by } = botUpdateChangeOriginOf(context, { botToken })
  // No chat behind the command: a person at a terminal on this computer.
  if (!by && !botToken && !botShareScopeOf(context)) {
    return
  }
  if (by?.kind !== 'bot' || !by.sessionId) {
    throw new InvalidArgumentError(refusal)
  }
  const { runtime } = context
  const { turn } = await readBotTurn(runtime, runtime.getOrchestrationDb(), by.sessionId)
  if (!turnAskedByOwner(turn, shared)) {
    throw new InvalidArgumentError(refusal)
  }
}

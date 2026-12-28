// Changes only a bot's owner makes, which the owner may also ask a bot for in chat.
import { turnActsForOwner } from '../../../../../bots/access/bot-request-asker'
import { botUpdateChangeOriginOf } from '../../../callers/rpc-change-origin'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { readBotTurn } from '../../orchestration/messaging/bot-turn-read'

/** Passes the owner's Orca, their own terminal, and a bot's chat while it answers the owner's own
 *  message: not a teammate's, another agent's, an automation's or a worker's report. */
export async function ownersRequestOnly(
  context: RpcContext,
  refusal: string,
  botToken?: string
): Promise<void> {
  if (!isAgentRpcCaller(context.caller)) {
    return
  }
  const { by } = botUpdateChangeOriginOf(context, { botToken })
  // No chat behind the command: a person at a terminal on this computer.
  if (!by && !botToken) {
    return
  }
  if (by?.kind !== 'bot' || !by.sessionId) {
    throw new InvalidArgumentError(refusal)
  }
  const { runtime } = context
  const { turn } = await readBotTurn(runtime, runtime.getOrchestrationDb(), by.sessionId)
  const asked =
    turn.rootItemId !== null &&
    !turn.readBack &&
    !turn.automationRun &&
    !turn.sentByAgentCli &&
    turn.requestIds.length === 0
  if (!asked || !turnActsForOwner(turn)) {
    throw new InvalidArgumentError(refusal)
  }
}

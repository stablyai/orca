import type { RpcContext } from '../core'
import { InvalidArgumentError } from '../rpc-argument-errors'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'

export function requireBotBudgetOwner(
  context: Pick<RpcContext, 'caller' | 'callerScope' | 'plugin'>
): void {
  if (
    (context.caller?.kind !== 'desktop' && context.caller?.kind !== 'paired-device') ||
    isAgentRpcCaller(context.caller) ||
    context.plugin ||
    context.callerScope?.kind === 'bot-share'
  ) {
    throw new InvalidArgumentError('Only the owner can change a bot’s daily budget, in Orca.')
  }
}

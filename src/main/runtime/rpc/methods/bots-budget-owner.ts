import type { RpcContext } from '../core'
import { InvalidArgumentError } from '../rpc-argument-errors'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'

export function requireBotBudgetOwner(
  context: Pick<RpcContext, 'caller' | 'callerScope' | 'plugin'>
): void {
  const scope = context.callerScope
  const owner =
    context.caller?.kind === 'desktop'
      ? scope === undefined || scope.kind === 'owner'
      : context.caller?.kind === 'paired-device' &&
        (scope?.kind === 'mobile'
          ? !scope.delegated || scope.budgetOwner === true
          : scope?.kind === 'runtime-paired' &&
            !scope.browser &&
            scope.grants.includes('desktop-control'))
  if (
    !owner ||
    isAgentRpcCaller(context.caller) ||
    context.plugin ||
    context.callerScope?.kind === 'bot-share'
  ) {
    throw new InvalidArgumentError('Only the owner can change a bot’s daily budget, in Orca.')
  }
}

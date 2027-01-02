import { InvalidArgumentError, type RpcContext } from '../core'
import { isPersonRpcCaller } from './rpc-caller-identity'

/** Accepts paired windows from before the person-approvals capability; refuses the CLI, agents, plugins and peers. */
export function requirePersonInteractionCaller(ctx: RpcContext, action: string): void {
  if (!isPersonRpcCaller(ctx) || ctx.orchestrationCaller !== undefined) {
    throw new InvalidArgumentError(`Only a person using Orca desktop or mobile can ${action}.`)
  }
}

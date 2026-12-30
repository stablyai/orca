import { InvalidArgumentError, type RpcContext } from '../core'
import { isAgentRpcCaller } from './rpc-caller-identity'

/** An integration's credentials change for the desktop app, the CLI on this host's own socket
 *  (recovery where no app is paired), or a paired client that is not known to be an agent. A CLI
 *  that says it is one, or an agent session's forwarded call, is refused over a pairing. */
export function assertIntegrationCredentialCaller(
  context: Pick<RpcContext, 'caller' | 'orchestrationCaller'>,
  refusal: string
): void {
  const { caller } = context
  // Why not isPersonCaller: paired apps older than the person claim send none and must keep working.
  const pairedAgent =
    caller?.kind === 'paired-device' &&
    (isAgentRpcCaller(caller) || context.orchestrationCaller !== undefined)
  if (!caller || pairedAgent) {
    throw new InvalidArgumentError(refusal)
  }
}

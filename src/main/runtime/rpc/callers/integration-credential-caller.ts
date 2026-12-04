import { InvalidArgumentError, type RpcContext } from '../core'
import { isPersonCaller } from '../methods/orchestration/access/worker-approval-access'

/** An integration's credentials change for a person in Orca, or for the CLI on this host's own
 *  socket (recovery where no app is paired); never for a CLI or another Orca calling over a pairing. */
export function assertIntegrationCredentialCaller(
  context: Pick<RpcContext, 'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities'>,
  refusal: string
): void {
  if (context.caller?.kind !== 'local-cli' && !isPersonCaller(context)) {
    throw new InvalidArgumentError(refusal)
  }
}

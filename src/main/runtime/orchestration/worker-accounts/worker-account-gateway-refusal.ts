import { OrchestrationError } from '../orchestration-error'

/** A host on a build before the rename to credential gateway refuses the grant's new kind as an
 *  invalid argument; say what to do about it instead of passing the bare refusal on. */
export function gatewayGrantRefusal(serverName: string, error: unknown): unknown {
  if (!(error instanceof OrchestrationError) || error.code !== 'invalid_argument') {
    return error
  }
  return new OrchestrationError(
    'invalid_argument',
    `${serverName} refused the credential gateway grant (${error.message}). If it runs an Orca from before the credential gateway, update Orca on ${serverName}.`,
    { effectsApplied: false }
  )
}

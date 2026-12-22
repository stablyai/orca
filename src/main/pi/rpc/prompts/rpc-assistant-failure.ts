import type { AgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { piStoredCredentialProviders } from '../../pi-stored-credential-providers'
import { isPiProviderUnauthorized, piRpcFailureFact } from './rpc-provider-failure'

/** A failed Pi reply; `checked` resolves to its failure once the 401's credential source is known. */
export function piAssistantFailure(
  error: string,
  provider: string | undefined,
  accountDir: string | undefined
): { failure: AgentSessionFailureFact; checked?: Promise<AgentSessionFailureFact> } {
  const failure = piRpcFailureFact(error, 'providerResponseFailed')
  if (!provider || !accountDir || !isPiProviderUnauthorized(error)) {
    return { failure }
  }
  const checked = piStoredCredentialProviders(accountDir).then((providers) =>
    providers.includes(provider) ? failure : piRpcFailureFact(error, 'providerResponseFailed', true)
  )
  return { failure, checked }
}

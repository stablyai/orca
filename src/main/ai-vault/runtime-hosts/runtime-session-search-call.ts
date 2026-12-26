import type { AiVaultSearchTarget } from '../../../shared/ai-vault/search/ai-vault-search-types'
import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'

/**
 * Settings polls a host's index status while it is open; a poll is no use of an idle host, so it
 * must not keep a WSL host from idle-stopping. Search and the enable switch are the user's.
 */
const BACKGROUND_SESSION_SEARCH_METHODS: ReadonlySet<string> = new Set(['aiVault.searchStatus'])

// Preserve RPC refusal codes so search recognizes older hosts that lack the method.
export async function callRuntimeSessionSearch(
  userDataPath: string,
  environmentId: string,
  method: string,
  params: Record<string, unknown>,
  target?: AiVaultSearchTarget
): Promise<unknown> {
  const background = BACKGROUND_SESSION_SEARCH_METHODS.has(method)
  const response =
    background || target
      ? await callRuntimeEnvironment(
          userDataPath,
          environmentId,
          method,
          params,
          undefined,
          target?.pairingRevision,
          undefined,
          {
            ...(background ? { background: true } : {}),
            ...(target?.runtimeId ? { expectedEnvironmentRuntimeId: target.runtimeId } : {})
          }
        )
      : await callRuntimeEnvironment(userDataPath, environmentId, method, params)
  if (response.ok === true) {
    return response.result
  }
  throw Object.assign(new Error(response.error.message), { code: response.error.code })
}

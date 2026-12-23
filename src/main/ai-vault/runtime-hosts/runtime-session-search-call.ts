import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'

/**
 * Settings polls a host's index status while it is open; a poll is no use of an idle host, so it
 * must not keep a WSL host from idle-stopping (E9). Search and the enable switch are the user's.
 */
const BACKGROUND_SESSION_SEARCH_METHODS: ReadonlySet<string> = new Set(['aiVault.searchStatus'])

// Preserve RPC refusal codes so search recognizes older hosts that lack the method.
export async function callRuntimeSessionSearch(
  userDataPath: string,
  environmentId: string,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const response = BACKGROUND_SESSION_SEARCH_METHODS.has(method)
    ? await callRuntimeEnvironment(
        userDataPath,
        environmentId,
        method,
        params,
        undefined,
        undefined,
        undefined,
        { background: true }
      )
    : await callRuntimeEnvironment(userDataPath, environmentId, method, params)
  if (response.ok === true) {
    return response.result
  }
  throw Object.assign(new Error(response.error.message), { code: response.error.code })
}

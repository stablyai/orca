import type { UsageProviderKey } from '#shared/backend/backend-service-constants'
import type { RpcMethodName } from '#shared/rpc-contract/rpc-params-catalog.generated'
import { createUsageProviderApi } from '../../../../preload/usage/usage-provider-api'
import type { PreloadApi } from '../../../../preload/api-types'

// Other reads wait for the host to rescan its transcripts; a first scan outlasts the default timeout.
const USAGE_SCAN_TIMEOUT_MS = 10 * 60_000
const IMMEDIATE_USAGE_ACTIONS = new Set(['getScanState', 'getSnapshot', 'setEnabled'])

export type RuntimeUsageCaller = (
  method: RpcMethodName,
  params: unknown,
  timeoutMs?: number
) => Promise<unknown>

/** A host's usage, computed by the host that holds the transcripts and read over runtime RPC. */
export function createRuntimeUsageProviderApi<Key extends UsageProviderKey>(
  call: RuntimeUsageCaller,
  prefix: Key
): PreloadApi[Key] {
  return createUsageProviderApi(
    {
      invoke: async (method, params) => {
        const action = method.slice(method.indexOf(':') + 1)
        const result = await call(
          'usage.call',
          { method, params },
          IMMEDIATE_USAGE_ACTIONS.has(action) ? undefined : USAGE_SCAN_TIMEOUT_MS
        )
        // A host may support usage.call but have no implementation for this provider.
        if (
          action === 'getScanState' &&
          (!result ||
            typeof result !== 'object' ||
            !('enabled' in result) ||
            typeof result.enabled !== 'boolean')
        ) {
          throw new Error('This host did not return a usage scan state.')
        }
        return result
      }
    },
    prefix
  )
}

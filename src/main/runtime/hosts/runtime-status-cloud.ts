// Orca Cloud's additions to runtime status: kept beside upstream's runtime-status.ts so that file stays upstream's.
import { ORCA_CLOUD_HOST_RUNTIME_CAPABILITY } from '../../../shared/hosted-sandbox/orca-cloud-host-capability'
import { cloudDelegationRuntimeCapabilities } from '../../cloud-bots/delegation/cloud-delegation-service'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'

type Capabilities = NonNullable<RuntimeStatus['capabilities']>

let last: { base: Capabilities; key: string; result: Capabilities } | null = null

/**
 * The cached capability list plus the Orca Cloud host and cloud delegation capabilities. Read on every
 * status call, so a delegation toggle shows at once; the result keeps its identity while nothing changed.
 */
export function withCloudRuntimeCapabilities(base: Capabilities): Capabilities {
  const extra: Capabilities = [
    ...(process.env.ORCA_IS_CLOUD === '1' ? [ORCA_CLOUD_HOST_RUNTIME_CAPABILITY] : []),
    ...cloudDelegationRuntimeCapabilities()
  ]
  if (extra.length === 0) {
    return base
  }
  const key = extra.join('\n')
  if (last?.base !== base || last.key !== key) {
    const result = [...base, ...extra]
    Object.freeze(result)
    last = { base, key, result }
  }
  return last.result
}

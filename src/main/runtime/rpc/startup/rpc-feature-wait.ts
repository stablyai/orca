import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcMethod, RpcStreamingMethod } from '../core'
import type { RpcDispatchStreamingOptions } from '../dispatch/dispatcher-stream-options'
import {
  ORCAD_FEATURE_WAIT_MS,
  resolveOrcadFeatureRequirement,
  rpcMethodFeatureWait
} from './orcad-readiness'
import { waitForStartupPhases } from './startup-phase-wait'

export function rpcFeatureWait(
  runtime: OrcaRuntimeService,
  { method, params }: { method: RpcMethod | RpcStreamingMethod; params: unknown },
  options?: RpcDispatchStreamingOptions
): Promise<void> | null {
  const requires = resolveOrcadFeatureRequirement(method.requires, params)
  const signals = [options?.signal, options?.connectionSignal]
  const load = runtime.loadProviderAccountServices
  if (
    load &&
    (requires.includes('accounts') ||
      (method.name.startsWith('accounts.') && method.name !== 'accounts.unsubscribe') ||
      method.name === 'agentSession.accountUsage')
  ) {
    // Like orcad startup, never install a subscription after its connection closed.
    if (signals.some((signal) => signal?.aborted)) {
      return Promise.reject(new Error('runtime_unavailable'))
    }
    return waitForStartupPhases([load()], ORCAD_FEATURE_WAIT_MS, signals).then((outcome) => {
      if (outcome !== 'ready') {
        throw new Error('runtime_unavailable')
      }
    })
  }
  return rpcMethodFeatureWait(requires, signals)
}

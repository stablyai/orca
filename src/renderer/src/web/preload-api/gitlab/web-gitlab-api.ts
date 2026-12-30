import type { PreloadApi } from '../../../../../preload/api-types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { WebGitLabRuntimeMethod } from './web-gitlab-routes'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  createRuntimeGitLabApi,
  RuntimeCapabilityMissingError
} from '@/runtime/repository-gitlab/runtime-gitlab-api'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  assertEnvironmentPairing,
  callEnvironmentEnvelope,
  callRuntimeResult,
  getRemoteRuntimeStatus
} from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironment } from '../../runtime/client/web-runtime-session'

export type WebGitLabApi = NonNullable<PreloadApi['gl']>

export function createGitLabApi(): WebGitLabApi {
  // Tasks checks each project's MR list; overlapping checks for one pairing share a status, and nothing outlives it.
  const inFlightStatus = new Map<string, Promise<RuntimeStatus>>()
  const statusFor = (environmentId: string, pairingRevision: number): Promise<RuntimeStatus> => {
    const key = `${environmentId}\0${pairingRevision}`
    const existing = inFlightStatus.get(key)
    if (existing) {
      return existing
    }
    const status = callEnvironmentEnvelope<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
      environmentId,
      'status.get',
      undefined,
      15_000,
      pairingRevision
    ).then(unwrapRuntimeRpcResult)
    inFlightStatus.set(key, status)
    void status.finally(() => inFlightStatus.delete(key)).catch(() => {})
    return status
  }
  return createRuntimeGitLabApi({
    call: async <Method extends WebGitLabRuntimeMethod>(
      method: Method,
      params?: unknown,
      options?: { requiredCapability?: RuntimeCapability }
    ) => {
      if (!options?.requiredCapability) {
        return callRuntimeResult<RpcResultByMethod[Method]>(method, params)
      }
      const environment = requireActiveEnvironment()
      const pairingRevision = environment.pairingRevision ?? environment.createdAt
      const status = await statusFor(environment.id, pairingRevision)
      // Read the answer only for the pairing that asked; a re-pair rejects instead of refusing.
      assertEnvironmentPairing(environment.id, pairingRevision)
      if (status.capabilities?.includes(options.requiredCapability) !== true) {
        throw new RuntimeCapabilityMissingError()
      }
      // Pinned to the runtime that answered, so a reconnect can't serve the call unchecked.
      return unwrapRuntimeRpcResult(
        await callEnvironmentEnvelope<RpcResultByMethod[Method]>(
          environment.id,
          method,
          params,
          undefined,
          pairingRevision,
          status.runtimeId
        )
      )
    },
    supportsCapability: async (capability) => {
      const status = await getRemoteRuntimeStatus()
      return status.capabilities?.includes(capability) === true
    }
  })
}

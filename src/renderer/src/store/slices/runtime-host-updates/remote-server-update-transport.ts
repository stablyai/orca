import type { RemoteServerUpdaterSnapshot } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RemoteServerUpdateTransport } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'

/** The pairing a check or update was admitted for, and whether it still owns its entry. */
export type RemoteServerUpdateBinding = {
  pairingRevision: number | null
  isCurrent: () => boolean
}

/**
 * A transport for one check or update. Main refuses its updater calls once the server is
 * re-paired (expectedEnvironmentPairingRevision), and every step stops once the work no longer
 * owns its entry, so a superseded update ends at its next call or poll instead of running on.
 */
export function createRemoteServerUpdateTransport(
  binding: RemoteServerUpdateBinding
): RemoteServerUpdateTransport {
  const assertCurrent = (): void => {
    if (!binding.isCurrent()) {
      throw new Error('remote_update_superseded')
    }
  }
  const pairing =
    binding.pairingRevision === null
      ? {}
      : { expectedEnvironmentPairingRevision: binding.pairingRevision }
  const callUpdater = async <TResult>(
    environmentId: string,
    method: string,
    params?: unknown,
    timeoutMs = 15_000
  ): Promise<TResult> => {
    assertCurrent()
    const response = await window.api.runtimeEnvironments.call({
      selector: environmentId,
      method,
      params,
      timeoutMs,
      ...pairing
    })
    assertCurrent()
    return unwrapRuntimeRpcResult(response as RuntimeRpcResponse<TResult>)
  }
  return {
    getRuntimeStatus: async (environmentId, timeoutMs, options) => {
      assertCurrent()
      const response = await window.api.runtimeEnvironments.getStatus({
        selector: environmentId,
        timeoutMs,
        ...options
      })
      assertCurrent()
      return unwrapRuntimeRpcResult<RuntimeStatus>(response)
    },
    getUpdaterStatus: (environmentId, timeoutMs) =>
      callUpdater<RemoteServerUpdaterSnapshot>(
        environmentId,
        'updater.getStatus',
        undefined,
        timeoutMs
      ),
    check: (environmentId, options) =>
      callUpdater<RemoteServerUpdaterSnapshot>(environmentId, 'updater.check', options),
    download: (environmentId) =>
      callUpdater<RemoteServerUpdaterSnapshot>(environmentId, 'updater.download'),
    install: (environmentId) => callUpdater(environmentId, 'updater.install'),
    wait: async (milliseconds) => {
      await new Promise((resolve) => window.setTimeout(resolve, milliseconds))
      assertCurrent()
    },
    describeError: remoteServerUpdateErrorMessage
  }
}

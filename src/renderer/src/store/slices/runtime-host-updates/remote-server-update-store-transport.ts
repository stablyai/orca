import type { AppState } from '../../types'
import type { RemoteServerUpdaterSnapshot } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTransport
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'

/**
 * With `pairings`, the host refuses updater calls for a server re-paired since they were read.
 * With `owned`, nothing more is sent once it returns false, which ends a superseded check.
 */
export function createTransport(
  pairings?: ReadonlyMap<string, number>,
  owned?: () => boolean
): RemoteServerUpdateTransport {
  const host = (): typeof window.api.runtimeEnvironments => {
    if (owned && !owned()) {
      throw new Error('Superseded')
    }
    return window.api.runtimeEnvironments
  }
  const callUpdater = async <TResult>(
    environmentId: string,
    method: string,
    params?: unknown,
    timeoutMs = 15_000
  ): Promise<TResult> =>
    host()
      .call({
        selector: environmentId,
        method,
        params,
        timeoutMs,
        expectedEnvironmentPairingRevision: pairings?.get(environmentId)
      })
      .then((response) => unwrapRuntimeRpcResult(response as RuntimeRpcResponse<TResult>))
  return {
    getRuntimeStatus: async (environmentId, timeoutMs, options) =>
      host()
        .getStatus({ selector: environmentId, timeoutMs, ...options })
        .then((response) => unwrapRuntimeRpcResult<RuntimeStatus>(response)),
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
    install: (environmentId, options) => callUpdater(environmentId, 'updater.install', options),
    wait: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
    describeError: remoteServerUpdateErrorMessage
  }
}

/**
 * A check or update may only replace the entry it put there. A re-pair, a removal or a newer check
 * swaps that entry, which ends the older writer's say whatever order catalogs arrive in.
 */
export const ownsEntry = (get: () => AppState, own: RemoteServerUpdateEntry) => (): boolean =>
  get().remoteServerUpdates.get(own.environmentId) === own

export function replaceOwnEntry(
  get: () => AppState,
  set: (updates: Pick<AppState, 'remoteServerUpdates'>) => void,
  own: RemoteServerUpdateEntry,
  next: RemoteServerUpdateEntry
): void {
  if (ownsEntry(get, own)()) {
    set({ remoteServerUpdates: new Map(get().remoteServerUpdates).set(own.environmentId, next) })
  }
}

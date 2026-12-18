import type { AppState } from '../../types'
import type { RemoteServerUpdaterSnapshot } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTransport
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { RuntimeRpcCallError, unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isRuntimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { getManagedOrcadApi } from '@/runtime/hosts/installation/managed-orcad-api-availability'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { orcadUpdateAnywayConfirmation } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  forceUpdateMessage,
  managedServerOutcomeLabel
} from '@/components/settings/runtime-environments/managed-servers/managed-server-copy'

/**
 * With `pairings`, the host refuses updater calls for a server re-paired since they were read.
 * With `expectedRuntimeId`, check/download/install refuse a server restarted since it was checked.
 * With `owned`, nothing more is sent once it returns false, which ends a superseded check.
 */
export function createTransport(
  pairings?: ReadonlyMap<string, number>,
  owned?: () => boolean,
  expectedRuntimeId?: string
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
    timeoutMs = 15_000,
    pinRuntimeId?: string
  ): Promise<TResult> => {
    try {
      return await host()
        .call({
          selector: environmentId,
          method,
          params,
          timeoutMs,
          expectedEnvironmentPairingRevision: pairings?.get(environmentId),
          ...(pinRuntimeId ? { expectedEnvironmentRuntimeId: pinRuntimeId } : {})
        })
        .then((response) => unwrapRuntimeRpcResult(response as RuntimeRpcResponse<TResult>))
    } catch (error) {
      if (
        pinRuntimeId &&
        error instanceof RuntimeRpcCallError &&
        error.code === 'runtime_environment_changed' &&
        !isRuntimeEnvironmentPairingChangedError(error)
      ) {
        throw new Error('remote_update_runtime_changed')
      }
      throw error
    }
  }
  const managedOrcad = getManagedOrcadApi()
  const managed = async <TResult>(call: () => Promise<TResult>): Promise<TResult> => {
    host()
    try {
      return await call()
    } catch (error) {
      throw new Error(readIpcErrorDetail(error) ?? String(error))
    }
  }
  const callPinned = <TResult>(environmentId: string, method: string, params?: unknown) =>
    callUpdater<TResult>(environmentId, method, params, undefined, expectedRuntimeId)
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
      callPinned<RemoteServerUpdaterSnapshot>(environmentId, 'updater.check', options),
    download: (environmentId) =>
      callPinned<RemoteServerUpdaterSnapshot>(environmentId, 'updater.download'),
    install: (environmentId, options) => callPinned(environmentId, 'updater.install', options),
    wait: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
    describeError: remoteServerUpdateErrorMessage,
    fencesRuntimeId: Boolean(expectedRuntimeId),
    ...(managedOrcad
      ? {
          getManagedStatus: (environmentId: string) =>
            managed(() =>
              managedOrcad.getStatus({ selector: environmentId, terminalCensus: false })
            ),
          updateManaged: (environmentId, pastLiveTerminals, offer) => {
            const pairing = pairings?.get(environmentId)
            if (pairing !== undefined && offer?.pairingRevision !== pairing) {
              return Promise.reject(new Error('The server changed. Check for updates again.'))
            }
            return managed(() =>
              managedOrcad.update({
                selector: environmentId,
                ...(pastLiveTerminals ? { pastLiveTerminals } : {}),
                ...(offer ? { offer } : {})
              })
            )
          },
          describeManagedOutcome: (result, held) =>
            held
              ? forceUpdateMessage(
                  undefined,
                  orcadUpdateAnywayConfirmation(result) === 'uncounted'
                    ? { uncounted: true }
                    : { liveTerminals: result.liveTerminals }
                )
              : managedServerOutcomeLabel(result)
        }
      : {})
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

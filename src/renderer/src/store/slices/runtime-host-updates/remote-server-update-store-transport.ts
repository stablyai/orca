import type { AppState } from '../../types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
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
import {
  orcadUpdateAnywayConfirmation,
  orcadUpdateConsent
} from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  forceUpdateMessage,
  managedServerOutcomeLabel
} from '@/runtime/hosts/updates/managed-server-copy'

type UpdaterMethod = Extract<TypedReplyMethod, `updater.${string}`>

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
  const callUpdater = async <Method extends UpdaterMethod>(
    environmentId: string,
    method: Method,
    params?: RpcSendParams<Method>,
    timeoutMs = 15_000,
    pinRuntimeId?: string
  ): Promise<RpcResultByMethod[Method]> => {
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
        .then((response) =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge answers `unknown`; the host replies to this method with its RpcResultByMethod row.
          unwrapRuntimeRpcResult(response as RuntimeRpcResponse<RpcResultByMethod[Method]>)
        )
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
  const callPinned = <Method extends UpdaterMethod>(
    environmentId: string,
    method: Method,
    params?: RpcSendParams<Method>
  ) => callUpdater(environmentId, method, params, undefined, expectedRuntimeId)
  return {
    getRuntimeStatus: async (environmentId, timeoutMs, options) =>
      host()
        .getStatus({ selector: environmentId, timeoutMs, ...options })
        .then((response) => unwrapRuntimeRpcResult<RuntimeStatus>(response)),
    getUpdaterStatus: (environmentId, timeoutMs) =>
      callUpdater(environmentId, 'updater.getStatus', undefined, timeoutMs),
    check: (environmentId, options) => callPinned(environmentId, 'updater.check', options),
    download: (environmentId) => callPinned(environmentId, 'updater.download'),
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
          updateManaged: (environmentId, pastLiveTerminals) =>
            managed(() =>
              managedOrcad.update({
                selector: environmentId,
                ...(pastLiveTerminals ? { pastLiveTerminals } : {})
              })
            ),
          describeManagedOutcome: (result, held) => {
            const confirmation = held && orcadUpdateAnywayConfirmation(result)
            return confirmation
              ? forceUpdateMessage(undefined, {
                  ...orcadUpdateConsent(null, confirmation),
                  liveTerminals: result.liveTerminals
                })
              : managedServerOutcomeLabel(result)
          }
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

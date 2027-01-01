import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '../../types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  inspectRemoteServerUpdate,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateTransport
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import {
  RuntimeRpcCallError,
  runtimeRpcErrorData,
  unwrapRuntimeRpcResult
} from '@/runtime/rpc/calls/runtime-rpc-result'
import { RemoteServerUpdaterStatusError } from '#shared/remote-runtime/host-updates/remote-server-updater-polling'
import { isRuntimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { waitsForChatMove } from '#shared/updater/updater-failure-copy'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { isRuntimeHostContactRevoked } from '#shared/remote-runtime/host-status/runtime-host-status'
import { isRuntimeHostKnownUnreachable } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { getManagedOrcadApi } from '@/runtime/hosts/installation/managed-orcad-api-availability'
import { errorMessage } from '#shared/errors/error-message'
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
      // Older servers send only the message.
      const data = runtimeRpcErrorData(error)
      if ('messageCode' in data && typeof data.messageCode === 'string') {
        const { messageCode } = data
        throw new RemoteServerUpdaterStatusError({
          state: 'error',
          message: errorMessage(error),
          messageCode
        })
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

/** How often a waiting row asks whether the move there is over. */
const WAITING_RECHECK_MS = 5000

/** Nothing to ask: no contact with the server now, or it refused this pairing. */
function isOutOfContact(get: () => AppState, environmentId: string): boolean {
  const entry = get().runtimeStatusByEnvironmentId.get(environmentId)
  return (
    !entry?.snapshot ||
    isRuntimeHostKnownUnreachable(entry.snapshot) ||
    isRuntimeHostContactRevoked(entry)
  )
}

/** Ends once the server is back, or once its row was replaced or removed. */
function contactRegained(environmentId: string, owned: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const end = () => {
      stopContact()
      stopRow()
      resolve()
    }
    const stopContact = subscribeRuntimeHostContactRegained(environmentId, end)
    const stopRow = subscribeAppStoreKeys(['remoteServerUpdates'], () => owned() || end())
  })
}

/** Keeps a waiting row true: offers the update again once no chat moves, or shows what else failed.
 *  A server out of contact is asked again the moment it is back, not before. */
export async function followWaitingEntry(
  get: () => AppState,
  set: (updates: Pick<AppState, 'remoteServerUpdates'>) => void,
  own: RemoteServerUpdateEntry
): Promise<void> {
  const owned = ownsEntry(get, own)
  const transport = createTransport(undefined, owned)
  while (own.phase === 'waiting' && owned()) {
    await transport.wait(WAITING_RECHECK_MS)
    while (owned() && isOutOfContact(get, own.environmentId)) {
      await contactRegained(own.environmentId, owned)
    }
    if (!owned()) {
      return
    }
    const answer = await transport.getUpdaterStatus(own.environmentId).catch(() => null)
    if (!answer || (answer.status.state === 'error' && waitsForChatMove(answer.status))) {
      continue
    }
    const failure =
      answer.status.state === 'error' ? new RemoteServerUpdaterStatusError(answer.status) : null
    const environment = get().runtimeEnvironments.find(({ id }) => id === own.environmentId)
    // It may have come back on another version, so a restarted server is checked afresh.
    const next: RemoteServerUpdateEntry =
      !failure && environment && answer.runtimeId !== own.runtimeId
        ? await inspectRemoteServerUpdate(
            environment,
            await window.api.updater.getVersion(),
            transport
          )
        : {
            ...own,
            runtimeId: answer.runtimeId,
            phase: failure ? 'failed' : 'available',
            error: failure && remoteServerUpdateErrorMessage(failure)
          }
    replaceOwnEntry(get, set, own, next)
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

import { createRuntimeEnvironmentStatusOwnerRegistry } from '../status/runtime-environment-status-owner-registry'
import { runtimeEnvironmentConnectionPairingKey as getPairingKey } from './runtime-environment-capability-evidence'
import {
  observeSharedControlStatusResponse,
  resolveVerifiedSharedControlRuntime
} from './runtime-environment-verified-runtime'
import type { RuntimeEnvironmentCall } from '../requests/runtime-environment-call'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type {
  RuntimeOrchestrationEnvelope,
  RuntimeRequestGuard,
  RuntimeRequestPreparation,
  RuntimeRpcResponse
} from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RemoteRuntimeRequestConnection } from '../../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { probeAllRemoteRuntimeSocketsNow } from '../../../../shared/remote-runtime/remote-runtime-socket-liveness'
import type {
  RemoteRuntimeSharedConnectionDiagnostics,
  RemoteRuntimeSharedSubscription
} from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { publishRuntimeEnvironmentDiagnostics } from '../status/runtime-environment-diagnostics-broadcast'
import {
  desktopRequestClientCapabilities,
  sharedControlEnvironmentPolicy
} from './runtime-environment-shared-control-policy'
import {
  clearSharedControlAnswerSource,
  setSharedControlAnswerSource
} from './runtime-environment-shared-control-answers'
import {
  advanceRuntimeEnvironmentTransportGeneration,
  getRuntimeEnvironmentTransportGeneration
} from './runtime-environment-transport-generation'
import { noteRuntimeEnvironmentSharedControlContact } from '../status/runtime-environment-contact-loss'
import { declareWslHostClient } from '../../../wsl/host-lifecycle/wsl-host-client-declaration'
import { onWslHostIdleStopCleared } from '../../../wsl/host-lifecycle/wsl-host-idle-stop'
import { declarePairedDesktopAccount } from './paired-desktop-account-declaration'
import { notifyDesktopBrowserBridgeSharedControlReady } from '../../desktop-browser-bridge/desktop-browser-bridge-reconcile'
import { closeIdleReadSockets } from './runtime-environment-reused-reads'
import * as relayLink from './runtime-environment-relay-link'
import { noteOneLinkHostCapabilities } from './runtime-environment-one-link'
import { noteRemoteRuntimeConnectionReady } from './runtime-environment-connection-ready'

import { noteRuntimeEnvironmentTransportPublished } from './runtime-environment-transport-publication'
import { recordRemoteOutcome } from '../../../telemetry/remote-outcome-rollup'
import {
  requestConnections,
  sharedControlConnections
} from './runtime-environment-connection-caches'

export const {
  getRuntimeEnvironmentStatusOwner,
  withRuntimeEnvironmentStatusOwner,
  resetRuntimeEnvironmentStatusOwners,
  getRuntimeEnvironmentStatusSnapshot,
  getRuntimeEnvironmentStatusSnapshots,
  getOwnedRuntimeEnvironmentStatusOwner,
  listRuntimeEnvironmentStatusOwnerIds,
  retireRuntimeEnvironmentStatusOwner
} = createRuntimeEnvironmentStatusOwnerRegistry({
  closeRemoteRuntimeRequestConnection,
  getRemoteRuntimeSharedControlDiagnostics,
  sendRemoteRuntimeSharedControlRequest,
  ensureRemoteRuntimeSharedControlConnection,
  reconnectRemoteRuntimeSharedControlConnection,
  pauseRemoteRuntimeSharedControlRetry,
  // After each verified status the host may become one link (runtime-environment-one-link.ts).
  noteRemoteRuntimeHostCapabilities: (environmentId, pairedConnection, hostCapabilities) =>
    noteOneLinkHostCapabilities(environmentId, pairedConnection, hostCapabilities, () =>
      getSharedControlConnection(environmentId, pairedConnection)
    )
})

/** Consult owned authenticated transports without acquiring another host channel. */
export function isRemoteRuntimeConnectionReady(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection
): boolean {
  const pairingKey = getPairingKey(pairedConnection)
  const shared = sharedControlConnections.get(environmentId)
  const request = requestConnections.get(environmentId)
  return (
    (shared?.pairingKey === pairingKey && shared.connection.isReady()) ||
    (request?.pairingKey === pairingKey &&
      request.capabilitiesKey === desktopRequestClientCapabilities(environmentId).join('\0') &&
      request.connection.isReady())
  )
}

export function sendRemoteRuntimeConnectionRequest<TResult>(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeRpcResponse<TResult>> {
  const pairingKey = getPairingKey(pairedConnection)
  const clientCapabilities = desktopRequestClientCapabilities(environmentId)
  const capabilitiesKey = clientCapabilities.join('\0')
  let cached = requestConnections.get(environmentId)
  if (!cached || cached.pairingKey !== pairingKey || cached.capabilitiesKey !== capabilitiesKey) {
    if (cached && cached.pairingKey === pairingKey) {
      cached.connection.closeWhenIdle()
    } else {
      cached?.connection.close()
    }
    cached = {
      pairingKey,
      capabilitiesKey,
      connection: new RemoteRuntimeRequestConnection(
        pairedConnection,
        clientCapabilities,
        // Work that waits on a ready connection starts when the socket is, whatever opened it.
        () => noteRemoteRuntimeConnectionReady(environmentId)
      )
    }
    requestConnections.set(environmentId, cached)
    noteRuntimeEnvironmentTransportPublished(environmentId)
  }
  return cached.connection.request<TResult>(method, params, timeoutMs, signal)
}

export function closeRemoteRuntimeRequestConnection(environmentId: string): void {
  retireRuntimeEnvironmentStatusOwner(environmentId)
  const cached = requestConnections.get(environmentId)
  requestConnections.delete(environmentId)
  cached?.connection.close()
  closeIdleReadSockets(environmentId)
  closeRemoteRuntimeSharedControlConnection(environmentId)
}

export function sendRemoteRuntimeSharedControlRequest<TResult>(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  envelope?: RuntimeOrchestrationEnvelope,
  signal?: AbortSignal,
  prepareRequest?: RuntimeRequestPreparation,
  prepareGuard?: RuntimeRequestGuard,
  responseTimeoutMs?: number,
  idlePassive?: boolean,
  onDispatched?: () => void
): Promise<RuntimeRpcResponse<TResult>> {
  const connection = getSharedControlConnection(environmentId, pairedConnection)
  const observeStatus = method === 'status.get' && envelope?.executionHost === undefined
  let statusSocket: number | undefined
  const pending = connection.request<TResult>(method, params, timeoutMs, envelope, signal, {
    ...(observeStatus
      ? { beforeSend: () => void (statusSocket = connection.socketGeneration.peek()) }
      : {}),
    prepareRequest,
    prepareGuard,
    responseTimeoutMs,
    idlePassive,
    onDispatched
  })
  return observeStatus
    ? observeSharedControlStatusResponse(connection, () => statusSocket, pending)
    : pending
}

/** Send only on the shared socket that proved expectedRuntimeId; return null if it changed or is unproven. */
export async function sendRemoteRuntimeSharedControlRequestOnRuntime<TResult>(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection,
  call: RuntimeEnvironmentCall,
  expectedRuntimeId: string
): Promise<RuntimeRpcResponse<TResult> | null> {
  const shared = getSharedControlConnection(environmentId, pairedConnection)
  const verified = await resolveVerifiedSharedControlRuntime(shared, call)
  if (!verified || verified.runtimeId !== expectedRuntimeId) {
    return null
  }
  let socketChanged = false
  const beforeSend = (): void => {
    socketChanged = shared.socketGeneration.peek() !== verified.socketGeneration
    if (socketChanged) {
      throw new Error('Runtime connection changed before sending')
    }
  }
  try {
    return await shared.request<TResult>(
      call.method,
      call.params,
      call.timeoutMs,
      call.envelope,
      call.signal,
      {
        beforeSend,
        onDispatched: call.onDispatched,
        prepareRequest: call.prepareRequest,
        prepareGuard: call.prepareGuard,
        responseTimeoutMs: call.responseTimeoutMs,
        idlePassive: call.idlePassive
      }
    )
  } catch (error) {
    if (socketChanged) {
      return null
    }
    throw error
  }
}

export function subscribeRemoteRuntimeSharedControlRequest<TResult>(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  callbacks: {
    onResponse: (response: RuntimeRpcResponse<TResult>) => void
    onBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void
    onError: (error: { code: string; message: string }) => void
    onClose?: () => void
  },
  ...streamArgs: [signal?: AbortSignal, stream?: { idlePassive: true }]
): Promise<RemoteRuntimeSharedSubscription> {
  const connection = getSharedControlConnection(environmentId, pairedConnection)
  return connection.subscribe(method, params, timeoutMs, callbacks, ...streamArgs)
}

export function closeRemoteRuntimeSharedControlConnection(environmentId: string): void {
  relayLink.releaseRemoteRuntimeOneLink(environmentId)
  const cached = sharedControlConnections.get(environmentId)
  sharedControlConnections.delete(environmentId)
  clearSharedControlAnswerSource(environmentId)
  cached?.connection.close()
}

/** This desktop signed in, out or switched: every paired host it holds open hears the new account. */
export function redeclarePairedDesktopAccounts(): void {
  for (const { connection } of sharedControlConnections.values()) {
    if (connection.getDiagnostics().state === 'ready') {
      declarePairedDesktopAccount((method, params, timeoutMs) =>
        connection.request(method, params, timeoutMs)
      )
    }
  }
}

export function getRemoteRuntimeSharedControlDiagnostics(
  environmentId: string
): RemoteRuntimeSharedConnectionDiagnostics | null {
  return sharedControlConnections.get(environmentId)?.connection.getDiagnostics() ?? null
}

export function reconnectRemoteRuntimeSharedControlConnection(environmentId: string): void {
  sharedControlConnections.get(environmentId)?.connection.reconnectNow()
}

export function pauseRemoteRuntimeSharedControlRetry(environmentId: string): void {
  sharedControlConnections.get(environmentId)?.connection.pauseStandingRetry()
}

export function ensureRemoteRuntimeSharedControlConnection(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection
): void {
  if (!isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    getSharedControlConnection(environmentId, pairedConnection)
  }
}

// A woken host's held control socket reopens at once, replaying its streams (#46567).
onWslHostIdleStopCleared(reconnectRemoteRuntimeSharedControlConnection)

export function retryRemoteRuntimeSharedControlConnectionsNow(): void {
  for (const { connection } of sharedControlConnections.values()) {
    connection.retryNow()
    connection.probeNow()
  }
  // OPEN sockets can be dead after suspend with no reconnect timer; probe every socket (#9092).
  probeAllRemoteRuntimeSocketsNow()
}

function getSharedControlConnection(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection
): RemoteRuntimeSharedControlConnection {
  const pairingKey = getPairingKey(pairedConnection)
  let cached = sharedControlConnections.get(environmentId)
  if (!cached || cached.pairingKey !== pairingKey) {
    advanceRuntimeEnvironmentTransportGeneration(environmentId)
    cached?.connection.close()
    const transportGeneration = getRuntimeEnvironmentTransportGeneration(environmentId)
    let answeredAt: number | null = null
    const connection: RemoteRuntimeSharedControlConnection =
      new RemoteRuntimeSharedControlConnection(pairedConnection, {
        environmentId,
        ...sharedControlEnvironmentPolicy(environmentId, pairingKey),
        // Ws pongs can come from a relay hop or a runtime whose request path is stuck (#39785).
        appHeartbeat: {
          onWakeProbeResult: (result) => {
            void recordRemoteOutcome(
              result === 'ok'
                ? 'shared_control_wake_probe_ok'
                : 'shared_control_wake_probe_unresponsive'
            )
          }
        },
        // Ready for one link; a direct host uses it once its status lists binary channels.
        ...relayLink.controlLinkOptions(environmentId, pairedConnection, undefined, () =>
          // Only a retry it waits for: with a dial being prepared or in flight there is none to cut.
          connection.reconnect.endWait()
        ),
        // Every ready socket, including after a reconnect, re-declares this installation, and
        // the Orca account it is signed in to.
        onReady: async () => {
          const request = (method: string, params: unknown, timeoutMs: number) =>
            connection.request(method, params, timeoutMs)
          declarePairedDesktopAccount(request)
          notifyDesktopBrowserBridgeSharedControlReady(environmentId)
          noteRemoteRuntimeConnectionReady(environmentId)
          await declareWslHostClient(environmentId, request)
        },
        // Wall-clock time includes suspend, expiring pre-sleep answers.
        onAnswered: () => {
          answeredAt = Date.now()
        },
        onDiagnosticsChanged: (diagnostics) => {
          if (getRuntimeEnvironmentTransportGeneration(environmentId) !== transportGeneration) {
            return
          }
          publishRuntimeEnvironmentDiagnostics({
            environmentId,
            transportGeneration,
            diagnostics
          })
          noteRuntimeEnvironmentSharedControlContact(environmentId, diagnostics)
          getOwnedRuntimeEnvironmentStatusOwner(environmentId)?.connectionChanged(
            diagnostics.state === 'ready'
              ? 'ready'
              : diagnostics.state === 'closed' || diagnostics.state === 'reconnecting'
                ? 'disconnected'
                : 'connecting',
            diagnostics
          )
        }
      })
    cached = { pairingKey, answeredAt: () => answeredAt, connection }
    sharedControlConnections.set(environmentId, cached)
    noteRuntimeEnvironmentTransportPublished(environmentId)
    relayLink.claimRelayOneLink(environmentId, pairedConnection, connection)
    const entry = cached
    // Ready requires this socket's own server frame, which stamps its answer time.
    setSharedControlAnswerSource(environmentId, entry.connection, () =>
      entry.connection.getDiagnostics().state === 'ready' ? entry.answeredAt() : null
    )
  }
  return cached.connection
}

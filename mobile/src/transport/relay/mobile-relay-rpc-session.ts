import type { MobileRelayRpcSession } from './mobile-relay-rpc-session-contract'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../src/shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '../../../../src/shared/concurrency/promise-settlement-waiters'
import {
  PairingGetEndpointsResultSchema,
  type DeviceResumeConfirmed,
  type MobileRelayEndpoint
} from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { RelayE2eeLink } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { MOBILE_RELAY_CLIENT_PLATFORM } from '../encryption/mobile-relay-client-platform'
import { MobileRelayRpcStreams } from './mobile-relay-rpc-streams'
import { PairedE2EEAuthenticationError } from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { markRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import {
  withRpcEnvelopeFields,
  type RpcEnvelopeFields,
  type RpcRequestFrame
} from '../rpc/rpc-envelope-fields'
import { openRpcRequestBudget, resolvePostConnectRequestTimeout } from '../rpc/rpc-request-budget'
import { isRpcResponse } from '../../../../src/shared/remote-runtime/rpc/rpc-response-shape'
import { RelayDialStageTracker } from './relay-dial-stage'
import { RelayPendingRequests } from './relay-pending-requests'
import { MobileRelayConnectWaiters } from './mobile-relay-connect-waiters'
import {
  DECISIVE_PROBE_TIMEOUT_MS,
  livenessProbeFrame,
  RpcSessionLivenessWatchdog
} from '../rpc/rpc-session-liveness-watchdog'
import { settleMobileRuntimeCapabilities } from '../connection/mobile-runtime-capability-negotiation'
import type { RelayHostCloseReason } from '../../../../src/shared/remote-runtime/relay/relay-host-close-reason'

import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { ConnectionState } from '../connection/connection-state'
import type { RpcResponse } from '../rpc/rpc-wire-types'

let relayRpcSessionSequence = 0

export function connectMobileRelayRpcSession(args: {
  relay: MobileRelayEndpoint
  resumeToken: string
  resumeCredentialVersion: number
  resumeConfirmReqId: string
  deviceToken: string
  desktopPublicKeyB64: string
  requestTimeoutMs?: number
  onHostCloseReason?: (reason: RelayHostCloseReason) => void
  onLog?: ConnectionLogSink
  /** The paired host, so the capabilities its loaded page declares are advertised too. */
  hostId?: string
}): MobileRelayRpcSession {
  const requestTimeoutMs = args.requestTimeoutMs ?? 30_000
  const pending = new RelayPendingRequests()
  const stateListeners = new Set<(state: ConnectionState) => void>()
  let state: ConnectionState = 'connecting'
  let lastConnectedAt: number | null = null
  let attachDeadlineAt: number | null = null
  let resumeExpiresAt: number | null = null
  let resumeConfirmation: DeviceResumeConfirmed | null = null
  let failure: Error | null = null
  let closed = false
  let logSequence = 0
  const logSessionId = `${Date.now().toString(36)}-${(++relayRpcSessionSequence).toString(36)}`
  const livenessIdentity = {}
  const dialStage = new RelayDialStageTracker()
  const streams = new MobileRelayRpcStreams({
    nextId: () => pending.nextId(),
    sendFrame,
    waitForConnected: () => connectWaiters.wait(requestTimeoutMs)
  })

  const link = new RelayE2eeLink({
    platform: MOBILE_RELAY_CLIENT_PLATFORM,
    endpoint: args.relay,
    credential: args.resumeToken,
    expectedCredentialKind: 'resume',
    authCredential: { kind: 'token', deviceToken: args.deviceToken },
    desktopPublicKeyB64: args.desktopPublicKeyB64,
    onHostCloseReason: args.onHostCloseReason,
    onOpen: () => dialStage.advance('awaiting-hello'),
    onHello: (hello) => {
      if (
        hello.credentialKind !== 'resume' ||
        hello.acceptedCredentialVersion !== args.resumeCredentialVersion
      ) {
        fail(new Error('relay resume credential version mismatch'))
        return
      }
      attachDeadlineAt = hello.leaseExpiresAt
      resumeExpiresAt = hello.resumeExpiresAt
      dialStage.advance('handshaking')
      publishState('handshaking')
    },
    onAuthenticated: () => void confirmResume(),
    onText: (plaintext) => {
      livenessWatchdog.noteAuthenticatedInbound(livenessIdentity)
      handleText(plaintext)
    },
    onBinary: (plaintext) => {
      livenessWatchdog.noteAuthenticatedInbound(livenessIdentity)
      streams.handleBinary(plaintext)
    },
    onError: fail
  })

  const client: MobileRelayRpcSession = {
    async sendRequest(method, params, options) {
      if (options?.failWhenDisconnected && state !== 'connected') {
        throw new Error(`Not connected: ${method}`)
      }
      throwIfSignalAborted(options?.signal)
      const budget = openRpcRequestBudget(options)
      const connectTimeoutMs = budget.timeoutMs ?? requestTimeoutMs
      await waitForPromiseWithSignal(connectWaiters.wait(connectTimeoutMs), options?.signal)
      throwIfSignalAborted(options?.signal)
      const timeoutMs = resolvePostConnectRequestTimeout(budget, requestTimeoutMs)
      options?.beforeSend?.()
      return sendRpc(method, params, timeoutMs, false, options?.envelope, options?.signal)
    },

    subscribe(method, params, listener, options) {
      if (closed) {
        return () => {}
      }
      return streams.subscribe(method, params, listener, options)
    },

    updateTerminalSubscriptionViewport(terminal, viewport) {
      streams.updateTerminalViewport(terminal, viewport)
    },
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => lastConnectedAt,
    getLastInboundAt: () => livenessWatchdog.getLastInboundAt() || null,
    onStateChange(listener) {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    notifyForeground: (reason = 'focus') => {
      if (state === 'connected') {
        if (reason === 'app-resume') {
          livenessWatchdog.probeAfterBackground(livenessIdentity)
        } else {
          livenessWatchdog.probeNow(
            livenessIdentity,
            reason === 'network-change' ? DECISIVE_PROBE_TIMEOUT_MS : null
          )
        }
      }
    },
    close() {
      connectWaiters.releaseAll()
      if (closed) {
        return
      }
      closed = true
      livenessWatchdog.stop(livenessIdentity)
      link.close()
      pending.rejectAll(new Error('Client closed'))
      streams.clear()
      publishState('disconnected')
    },
    getDialStage: () => dialStage.getDialStage(),
    onDialStageChange: (listener) => dialStage.onDialStageChange(listener),
    getAttachDeadlineAt: () => attachDeadlineAt,
    getResumeExpiresAt: () => resumeExpiresAt,
    getResumeConfirmation: () => resumeConfirmation,
    getFailure: () => failure,
    probeLivenessNow: () => state === 'connected' && livenessWatchdog.probeCurrentDecisively()
  }
  const connectWaiters = new MobileRelayConnectWaiters(client)
  const livenessWatchdog = new RpcSessionLivenessWatchdog({
    transport: 'relay',
    // A link silent past the request timeout carries no reply the phone still awaits.
    isLinkBusy: (framesArrived, silentMs) =>
      framesArrived || (silentMs < requestTimeoutMs && pending.hasWritten()),
    idleProbeMs: 15_000,
    probeTimeoutMs: 4_000,
    missedProbeLimit: 2,
    voluntaryProbeMinIntervalMs: 10_000,
    sendProbe: (_identity, id) => state === 'connected' && sendFrame(livenessProbeFrame(id)),
    onTimeout: (evidence) => {
      args.onLog?.({
        id: `relay-liveness-${logSessionId}-${++logSequence}`,
        ts: Date.now(),
        level: 'error',
        code: 'liveness-timeout',
        path: 'relay',
        message: 'Relay health check failed',
        detail: `${evidence.reason}; ${evidence.missedProbes}/${evidence.missedProbeLimit} probes missed; last authenticated activity ${evidence.lastInboundAgeMs}ms ago`
      })
    },
    terminate: () => fail(new Error('relay session liveness timeout'))
  })
  return client

  async function confirmResume(): Promise<void> {
    dialStage.advance('confirming')
    try {
      // Pipeline capabilities update ahead of pairing.getEndpoints to save a full RTT before connected.
      const capsPromise = settleMobileRuntimeCapabilities(
        (method, params) => sendRpc(method, params, requestTimeoutMs, true),
        args.hostId
      )
      // Attach no-op handler while awaiting endpoints so an early failure cannot surface as unhandled.
      capsPromise.catch(() => {})
      const response = await sendRpc(
        'pairing.getEndpoints',
        { resumeConfirmReqId: args.resumeConfirmReqId },
        requestTimeoutMs,
        true
      )
      if (!response.ok) {
        throw new Error(response.error.code)
      }
      const result = PairingGetEndpointsResultSchema.parse(response.result)
      if (!result.resumeConfirmation || result.relay?.relayHostId !== args.relay.relayHostId) {
        throw new Error('relay resume confirmation missing')
      }
      resumeConfirmation = result.resumeConfirmation
      resumeExpiresAt = result.resumeConfirmation.resumeExpiresAt
      lastConnectedAt = Date.now()
      // Why: an unanswered advisory must not keep a slow relay from ever reaching connected.
      await capsPromise
      livenessWatchdog.start(livenessIdentity)
      publishState('connected')
    } catch (error) {
      fail(asError(error))
    }
  }

  function sendRpc(
    method: string,
    params: unknown,
    timeoutMs = requestTimeoutMs,
    beforeConnected = false,
    envelope?: RpcEnvelopeFields,
    signal?: AbortSignal
  ): Promise<RpcResponse> {
    if (closed || (!beforeConnected && state !== 'connected')) {
      return Promise.reject(new Error('relay session not connected'))
    }
    const id = pending.nextId()
    let timer: ReturnType<typeof setTimeout>
    const response = new Promise<RpcResponse>((resolve, reject) => {
      timer = setTimeout(() => {
        pending.drop(id)
        // Written requests may already have committed; timeout remains delivery-unknown.
        reject(markRpcDeliveryUnknown(new Error(`relay RPC timed out: ${method}`)))
      }, timeoutMs)
      pending.track(id, { resolve, reject, timer, written: false })
      if (!sendFrame({ id, method, params, envelope })) {
        clearTimeout(timer)
        pending.drop(id)
        reject(new Error('relay E2EE channel not ready'))
        return
      }
      pending.markWritten(id)
    })
    return signal
      ? sharedPromiseSettlementWaiters(response).wait({
          signal,
          onAbandon: () => {
            pending.drop(id)
            clearTimeout(timer)
          }
        })
      : response
  }

  function sendFrame({ envelope, ...request }: RpcRequestFrame): boolean {
    const wire = withRpcEnvelopeFields({ ...request, deviceToken: args.deviceToken }, envelope)
    return link.sendText(JSON.stringify(wire))
  }

  function handleText(plaintext: string): void {
    let value: unknown
    try {
      value = JSON.parse(plaintext)
    } catch {
      return
    }
    if (isRpcResponse(value)) {
      livenessWatchdog.noteProbeReply(livenessIdentity, value.id)
      if (!pending.settle(value)) {
        streams.handleResponse(value)
      }
    }
  }

  function publishState(next: ConnectionState): void {
    if (state === next) {
      return
    }
    state = next
    for (const listener of stateListeners) {
      listener(next)
    }
  }

  function fail(error: Error): void {
    if (closed) {
      return
    }
    closed = true
    failure = error
    livenessWatchdog.stop(livenessIdentity)
    streams.clear()
    link.close()
    pending.rejectAll(error)
    publishState(error instanceof PairedE2EEAuthenticationError ? 'auth-failed' : 'disconnected')
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

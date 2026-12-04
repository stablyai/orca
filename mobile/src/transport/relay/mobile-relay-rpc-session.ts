import type { MobileRelayRpcSession } from './mobile-relay-rpc-session-contract'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../src/shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '../../../../src/shared/concurrency/promise-settlement-waiters'
import type { MobileRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { MobileRelayE2eeLink } from '../encryption/mobile-relay-e2ee-link'
import { MobileRelayRpcStreams } from './mobile-relay-rpc-streams'
import { MobileE2EEAuthenticationError } from '../encryption/mobile-e2ee-v2-physical-channel'
import type { PrepareMobileDeviceKeyAuth } from '../encryption/mobile-device-key-auth-contract'
import { markRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import {
  withRpcEnvelopeFields,
  type RpcEnvelopeFields,
  type RpcRequestFrame
} from '../rpc/rpc-envelope-fields'
import { openRpcRequestBudget, resolvePostConnectRequestTimeout } from '../rpc/rpc-request-budget'
import { isRpcResponse } from '../rpc/rpc-response-shape'
import { RelayDialStageTracker } from './relay-dial-stage'
import { RelayPendingRequests } from './relay-pending-requests'
import { MobileRelayConnectWaiters } from './mobile-relay-connect-waiters'
import { DECISIVE_PROBE_TIMEOUT_MS } from '../rpc/rpc-session-liveness-watchdog'
import { createMobileRelayLivenessWatchdog } from './mobile-relay-liveness-watchdog'
import { createMobileRelayResumeConfirmationTracker } from './mobile-relay-resume-confirmation'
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
  createSocket?: (url: string, headers?: Record<string, string>) => WebSocket
  onHostCloseReason?: (reason: RelayHostCloseReason) => void
  onLog?: ConnectionLogSink
  /** The paired host, so the capabilities its loaded page declares are advertised too. */
  hostId?: string
  prepareDeviceKeyAuth?: PrepareMobileDeviceKeyAuth
}): MobileRelayRpcSession {
  const requestTimeoutMs = args.requestTimeoutMs ?? 30_000
  const pending = new RelayPendingRequests()
  const stateListeners = new Set<(state: ConnectionState) => void>()
  const inboundListeners = new Set<() => void>()
  let state: ConnectionState = 'connecting'
  let lastConnectedAt: number | null = null
  let attachDeadlineAt: number | null = null
  let resumeExpiresAt: number | null = null
  let failure: Error | null = null
  let closed = false
  const resumeConfirmation = createMobileRelayResumeConfirmationTracker({
    relayHostId: args.relay.relayHostId,
    resumeConfirmReqId: args.resumeConfirmReqId,
    hostId: args.hostId,
    isClosed: () => closed,
    sendEarlyRpc: (method, params) => sendRpc(method, params, requestTimeoutMs, true),
    onConfirmed: (confirmed) => {
      resumeExpiresAt = confirmed.resumeExpiresAt
    },
    onError: fail
  })
  const logSessionId = `${Date.now().toString(36)}-${(++relayRpcSessionSequence).toString(36)}`
  const livenessIdentity = {}
  const dialStage = new RelayDialStageTracker()
  const streams = new MobileRelayRpcStreams({
    nextId: () => pending.nextId(),
    sendFrame,
    waitForConnected: () => connectWaiters.wait(requestTimeoutMs)
  })

  const keyAuth = args.prepareDeviceKeyAuth?.(true)

  const link = new MobileRelayE2eeLink({
    endpoint: args.relay,
    credential: args.resumeToken,
    expectedCredentialKind: 'resume',
    deviceToken: args.deviceToken,
    authCredential: keyAuth?.authCredential,
    desktopPublicKeyB64: args.desktopPublicKeyB64,
    createSocket: args.createSocket,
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
    onReadyAccepted: () => {
      // Pipeline capabilities (counter 1) and pairing.getEndpoints (counter 2) right behind e2ee_auth (counter 0).
      void resumeConfirmation.start()
    },
    onAuthenticated: () => {
      keyAuth?.onAuthenticated()
      if (!resumeConfirmation.isStarted()) {
        void resumeConfirmation.start()
      }
      lastConnectedAt = Date.now()
      livenessWatchdog.start(livenessIdentity)
      publishState('connected')
    },
    onText: (plaintext) => {
      noteInbound()
      handleText(plaintext)
    },
    onBinary: (plaintext) => {
      noteInbound()
      streams.handleBinary(plaintext)
    },
    onError: (error) => {
      if (error instanceof MobileE2EEAuthenticationError) {
        const disposition = keyAuth?.onAuthRejected(error) ?? 'reject'
        if (disposition === 'fallback-to-token') {
          fail(new Error('E2EE device key rejected; falling back to bearer token'))
          return
        }
        if (disposition === 'retry') {
          fail(new Error('E2EE device registry temporarily unavailable'))
          return
        }
      }
      fail(error)
    }
  })

  const client: MobileRelayRpcSession = {
    async sendRequest(method, params, options) {
      if (options?.failWhenDisconnected && state !== 'connected') {
        throw new Error(`Not connected: ${method}`)
      }
      throwIfSignalAborted(options?.signal)
      const budget = openRpcRequestBudget(options)
      await waitForPromiseWithSignal(
        connectWaiters.wait(budget.timeoutMs ?? requestTimeoutMs),
        options?.signal
      )
      throwIfSignalAborted(options?.signal)
      options?.beforeSend?.()
      return sendRpc(
        method,
        params,
        resolvePostConnectRequestTimeout(budget, requestTimeoutMs),
        false,
        options?.envelope,
        options?.signal
      )
    },
    subscribe: (method, params, listener, options) =>
      closed ? () => {} : streams.subscribe(method, params, listener, options),
    updateTerminalSubscriptionViewport: (terminal, viewport) =>
      streams.updateTerminalViewport(terminal, viewport),
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => lastConnectedAt,
    getLastInboundAt: () => livenessWatchdog.getLastInboundAt() || null,
    getTranscriptHashB64: () => link.getTranscriptHashB64(),
    isDeviceKeyAuthenticated: () => link.isDeviceKeyAuthenticated(),
    onInbound: (listener) => (
      inboundListeners.add(listener),
      () => inboundListeners.delete(listener)
    ),
    onStateChange: (listener) => (
      stateListeners.add(listener),
      () => stateListeners.delete(listener)
    ),
    notifyForeground: (reason = 'focus') => {
      if (state !== 'connected') {
        return
      }
      if (reason === 'app-resume') {
        livenessWatchdog.probeAfterBackground(livenessIdentity)
        return
      }
      livenessWatchdog.probeNow(
        livenessIdentity,
        reason === 'network-change' ? DECISIVE_PROBE_TIMEOUT_MS : null
      )
    },
    close() {
      connectWaiters.releaseAll()
      if (closed) {
        return
      }
      teardownSession(new Error('Client closed'))
      publishState('disconnected')
    },
    getDialStage: () => dialStage.getDialStage(),
    onDialStageChange: (listener) => dialStage.onDialStageChange(listener),
    getAttachDeadlineAt: () => attachDeadlineAt,
    getResumeExpiresAt: () => resumeExpiresAt,
    getResumeConfirmation: () => resumeConfirmation.getConfirmation(),
    whenResumeConfirmed: () => resumeConfirmation.whenConfirmed(),
    getFailure: () => failure,
    probeLivenessNow: () => state === 'connected' && livenessWatchdog.probeCurrentDecisively()
  }
  const connectWaiters = new MobileRelayConnectWaiters(client)
  const livenessWatchdog = createMobileRelayLivenessWatchdog({
    logSessionId,
    timeoutMessage: 'Relay health check failed',
    requestTimeoutMs,
    hasWrittenPending: () => pending.hasWritten(),
    isConnected: () => state === 'connected',
    sendFrame,
    onLog: args.onLog,
    onTerminate: () => fail(new Error('relay session liveness timeout'))
  })
  if (keyAuth?.credentialNotReady) {
    // Wait for Keychain load instead of dialing Relay with a migrated sentinel as a bearer token.
    queueMicrotask(() => fail(new Error('E2EE device key not yet loaded from keychain')))
  }
  return client

  function noteInbound(): void {
    livenessWatchdog.noteAuthenticatedInbound(livenessIdentity)
    inboundListeners.forEach((listener) => listener())
  }

  function publishState(next: ConnectionState): void {
    if (state === next) {
      return
    }
    state = next
    stateListeners.forEach((listener) => listener(next))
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
        reject(markRpcDeliveryUnknown(new Error(`relay RPC timed out: ${method}`)))
      }, timeoutMs)
      pending.track(id, { resolve, reject, timer, written: false })
      if (!sendFrame({ id, method, params, envelope }, beforeConnected)) {
        clearTimeout(timer)
        pending.drop(id)
        return reject(new Error('relay E2EE channel not ready'))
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

  function sendFrame({ envelope, ...request }: RpcRequestFrame, allowEarly = false): boolean {
    const wireRequest = link.isDeviceKeyAuthenticated()
      ? request
      : { ...request, deviceToken: args.deviceToken }
    const json = JSON.stringify(withRpcEnvelopeFields(wireRequest, envelope))
    return allowEarly ? link.sendEarlyText(json) : link.sendText(json)
  }

  function handleText(plaintext: string): void {
    try {
      const value: unknown = JSON.parse(plaintext)
      if (isRpcResponse(value)) {
        livenessWatchdog.noteProbeReply(livenessIdentity, value.id)
        if (!pending.settle(value)) {
          streams.handleResponse(value)
        }
      }
    } catch {}
  }

  function teardownSession(error: Error): void {
    closed = true
    resumeConfirmation.cancel()
    livenessWatchdog.stop(livenessIdentity)
    streams.clear()
    link.close()
    pending.rejectAll(error)
  }

  function fail(error: Error): void {
    if (closed) {
      return
    }
    failure = error
    teardownSession(error)
    publishState(error instanceof MobileE2EEAuthenticationError ? 'auth-failed' : 'disconnected')
  }
}

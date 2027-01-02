import type { RelayControlClientOptions } from './relay-control-client-options'
import { randomUUID } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'
import { MOBILE_RELAY_CLOSE_CODE } from '#shared/remote-runtime/relay/mobile-relay-close-codes'
import type { RelayHostCloseReason } from '#shared/remote-runtime/relay/relay-host-close-reason'
import {
  RelayConnectionOpenMessageSchema,
  RelayControlErrorMessageSchema,
  RelayDrainMessageSchema,
  RelayHostChallengeMessageSchema,
  RelayHostHelloAckMessageSchema,
  encodeRelayHostHello,
  parseRelayControlMessage,
  type RelayHostHelloAckMessage,
  type RelayInviteCreatedMessage
} from './relay-control-protocol'
import { RelayControlRequests } from './relay-control-requests'
import type { DeviceCredentialInstallAuthorization } from './relay-control-requests'

import { answerRelayHostChallenge, type RelayHostChallenge } from './relay-host-proof'
import { RelayControlLiveness } from './relay-control-liveness'
import { createRelayControlSocket } from './relay-control-socket-factory'

type RelayControlState = 'idle' | 'opening' | 'proving' | 'active' | 'draining' | 'closed'

const RELAY_CONTROL_CONNECT_DEADLINE_MS = 15_000

/** The relay closed the control before it became active. */
export class RelayControlClosedError extends Error {
  constructor(
    readonly closeCode: number,
    message: string
  ) {
    super(message)
  }
}

function controlWebSocketUrl(cellUrl: string): { origin: string; url: string } {
  const parsed = new URL(cellUrl)
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('relay_cell_url_must_be_an_origin')
  }
  const origin = parsed.origin
  if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:'
  } else if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:'
  } else {
    throw new Error('relay_cell_url_must_use_http')
  }
  return { origin, url: `${parsed.origin}/v1/host/control` }
}

// The proof answering this control's host-challenge, or why the challenge is not one this control
// can answer. A failure names the failing check, never challenge field values.
function proveRelayHostChallenge(
  challenge: RelayHostChallenge,
  options: RelayControlClientOptions,
  relayOrigin: string
): { proofB64: string } | { failure: string | Error } {
  const invalid: { reason: string | Error } = { reason: 'unknown' }
  const proofB64 = answerRelayHostChallenge(challenge, {
    relayOrigin,
    ...options.identity,
    relayHostId: options.relayHostId,
    hostPublicKey: options.keypair.publicKey,
    hostSecretKey: options.keypair.secretKey,
    assignmentEpoch: options.assignmentEpoch,
    previousGeneration: options.previousGeneration,
    resumeRequested: Boolean(options.controlResumeSecret),
    serverClock: options.serverClock,
    onInvalid: (reason, error) => {
      invalid.reason = error ?? reason
    }
  })
  if (proofB64) {
    return { proofB64 }
  }
  return {
    failure:
      invalid.reason instanceof Error
        ? invalid.reason
        : `invalid host challenge: ${invalid.reason} origin=${relayOrigin}`
  }
}

const NORMAL_CLOSE_CODE = 1000
const REASONED_CLOSE_FLUSH_MS = 1_000

// Only auth loss sends a named close; rotation/drain/quit/sleep terminate abruptly to avoid false sign-outs.
// Bound named-close handshakes, then terminate so fencing remains hard.
function closeRelayControlSocket(
  socket: WebSocket | null,
  hostCloseReason?: RelayHostCloseReason
): void {
  if (!socket) {
    return
  }
  if (hostCloseReason && socket.readyState === socket.OPEN) {
    socket.close(NORMAL_CLOSE_CODE, hostCloseReason)
    const timer = setTimeout(() => socket.terminate(), REASONED_CLOSE_FLUSH_MS)
    timer.unref?.()
    return
  }
  socket.terminate()
}

export class RelayControlClient {
  private readonly relayOrigin: string
  private readonly controlUrl: string
  private readonly createSocket: NonNullable<RelayControlClientOptions['createSocket']>
  private readonly liveness: RelayControlLiveness
  private readonly requests: RelayControlRequests
  private socket: WebSocket | null = null
  private state: RelayControlState = 'idle'
  private renewedWhileConnecting: string | null = null
  private connectResolve: ((ack: RelayHostHelloAckMessage) => void) | null = null
  private connectReject: ((error: Error) => void) | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private controlErrorCode: string | null = null
  // How far a failed connect got; phones see every one of these only as 4404.
  private handshakePhase: 'opening' | 'awaiting-challenge' | 'awaiting-ack' = 'opening'

  constructor(private readonly options: RelayControlClientOptions) {
    const endpoint = controlWebSocketUrl(options.cellUrl)
    this.relayOrigin = endpoint.origin
    this.controlUrl = endpoint.url
    this.liveness = new RelayControlLiveness({
      cellUrl: this.relayOrigin,
      ping: () => this.socket?.ping(),
      send: (frame) => this.socket?.send(frame),
      isLive: () => this.isLive(),
      terminate: () => this.socket?.terminate(),
      random: options.livenessRandom,
      onStall: options.onStall
    })
    this.requests = new RelayControlRequests(options.onPendingChanged, (timeout) =>
      this.liveness.noteRequestTimeout(timeout)
    )
    this.createSocket = options.createSocket ?? createRelayControlSocket
  }

  connect(): Promise<RelayHostHelloAckMessage> {
    if (this.state !== 'idle') {
      return Promise.reject(new Error('relay_control_already_started'))
    }
    this.state = 'opening'
    const socket = this.createSocket(this.controlUrl, this.options.relayJwt)
    this.socket = socket
    socket.once('open', () => this.sendHostHello())
    socket.on('pong', () => this.liveness.notePong())
    socket.on('message', (raw, isBinary) => {
      this.liveness.noteInbound()
      if (isBinary) {
        this.failProtocol('binary control message')
        return
      }
      this.handleMessage(raw)
    })
    socket.once('error', (error) => {
      if (this.state === 'opening' || this.state === 'proving') {
        this.logConnectFailure('error')
        this.connectReject?.(error)
        this.clearConnectPromise()
      }
    })
    socket.once('close', (code) => this.handleClose(code))
    // Arm with the socket to bound both opening/proving; a handshakeTimeout would duplicate opening's deadline.
    this.connectTimer = setTimeout(
      () => this.expireConnect(),
      this.options.connectDeadlineMs ?? RELAY_CONTROL_CONNECT_DEADLINE_MS
    )
    this.connectTimer.unref()
    return new Promise((resolve, reject) => {
      this.connectResolve = resolve
      this.connectReject = reject
    })
  }

  get pendingRequestCount(): number {
    return this.requests.size
  }

  isLive(): boolean {
    return (
      (this.state === 'active' || this.state === 'draining') &&
      this.socket !== null &&
      this.socket.readyState === WebSocket.OPEN
    )
  }

  // A renewal that lands while this control is still connecting cannot be sent yet. Its hello
  // carried the older token, so it is sent on activation; otherwise the relay closes the control
  // with 4401 when that older token expires.
  refreshAuthorization(relayJwt: string): void {
    if (this.state === 'idle' || this.state === 'opening' || this.state === 'proving') {
      this.renewedWhileConnecting = relayJwt
      return
    }
    this.sendActive({ type: 'auth-refresh', relayJwt })
  }

  createInvite(
    relayDeviceId: string,
    reqId: string = randomUUID()
  ): Promise<RelayInviteCreatedMessage> {
    return this.requests.createInvite(reqId, relayDeviceId, (payload) => this.sendActive(payload))
  }

  revokeDevice(relayDeviceId: string, reqId: string = randomUUID()): Promise<void> {
    return this.requests.revokeDevice(reqId, relayDeviceId, (payload) => this.sendActive(payload))
  }

  installCredential(input: {
    reqId: string
    relayDeviceId: string
    newResumeTokenHash: string
    expectedCurrentHash?: string
    authorization: DeviceCredentialInstallAuthorization
  }): ReturnType<RelayControlRequests['installCredential']> {
    const { reqId, ...request } = input
    return this.requests.installCredential(reqId, request, (payload) => this.sendActive(payload))
  }

  credentialInstallStatus(
    relayDeviceId: string,
    reqId: string
  ): ReturnType<RelayControlRequests['credentialInstallStatus']> {
    return this.requests.credentialInstallStatus(reqId, relayDeviceId, (payload) =>
      this.sendActive(payload)
    )
  }

  confirmResume(
    basisConnId: string,
    reqId: string
  ): ReturnType<RelayControlRequests['confirmResume']> {
    return this.requests.confirmResume(reqId, basisConnId, (payload) => this.sendActive(payload))
  }

  closeNow(hostCloseReason?: RelayHostCloseReason): void {
    const wasConnecting = this.state === 'opening' || this.state === 'proving'
    this.state = 'closed'
    this.liveness.stop()
    if (wasConnecting) {
      this.connectReject?.(new Error('relay_control_closed'))
      this.clearConnectPromise()
    }
    this.requests.rejectAll(new Error('relay_control_closed'))
    const socket = this.socket
    this.socket = null
    closeRelayControlSocket(socket, hostCloseReason)
  }

  private sendHostHello(): void {
    if (!this.socket || this.state !== 'opening') {
      return
    }
    this.state = 'proving'
    this.handshakePhase = 'awaiting-challenge'
    this.socket.send(
      encodeRelayHostHello({
        ...this.options,
        hostPublicKeyB64: this.options.keypair.publicKeyB64
      })
    )
  }

  private handleMessage(raw: RawData): void {
    const message = parseRelayControlMessage(raw)
    if (!message) {
      this.failProtocol('invalid control JSON')
      return
    }
    const controlError = RelayControlErrorMessageSchema.safeParse(message)
    // Control errors in proving must retain their cause instead of becoming credential failure 4401.
    if (controlError.success) {
      if (!this.requests.resolveMessage(message)) {
        this.controlErrorCode = /^[a-z0-9_]{1,48}$/.test(controlError.data.code)
          ? controlError.data.code
          : 'unrecognized'
        console.warn(`[relay] control-error code=${this.controlErrorCode} state=${this.state}`)
      }
      return
    }
    if (this.state === 'proving') {
      this.handleProofMessage(message)
      return
    }
    if (this.state !== 'active' && this.state !== 'draining') {
      this.failProtocol('control message before activation')
      return
    }
    if (this.liveness.handleLivenessMessage(message)) {
      return
    }
    const connection = RelayConnectionOpenMessageSchema.safeParse(message)
    if (connection.success) {
      // Drain refuses new phones but still owns conn-opens issued earlier; dropping them strands pending attaches.
      this.options.onConnectionOpen(connection.data)
      return
    }
    const drain = RelayDrainMessageSchema.safeParse(message)
    if (drain.success) {
      this.state = 'draining'
      this.options.onDrain(drain.data)
      return
    }
    if (this.requests.resolveMessage(message)) {
      return
    }
    // Remote-wire compatibility requires dropping unknown well-formed frames and late replies.
    // Closing control would orphan every phone through reconnect throttling.
    const messageType = typeof message.type === 'string' ? message.type : 'unknown'
    console.warn(`[relay] ignoring unrecognized control message type=${messageType}`)
  }

  private handleProofMessage(message: Record<string, unknown>): void {
    const challenge = RelayHostChallengeMessageSchema.safeParse(message)
    if (challenge.success) {
      const proof = proveRelayHostChallenge(challenge.data, this.options, this.relayOrigin)
      if ('failure' in proof) {
        this.failProtocol(proof.failure)
        return
      }
      // Connect race: only the first path to deliver a valid challenge answers; the rest close unanswered.
      if (this.options.claimChallenge?.() === false) {
        this.closeNow()
        return
      }
      this.socket?.send(
        JSON.stringify({
          type: 'host-challenge-ack',
          challengeId: challenge.data.challengeId,
          proofB64: proof.proofB64
        })
      )
      this.handshakePhase = 'awaiting-ack'
      return
    }
    const ack = RelayHostHelloAckMessageSchema.safeParse(message)
    if (!ack.success) {
      this.failProtocol('invalid host proof message')
      return
    }
    this.state = 'active'
    this.liveness.start()
    this.connectResolve?.(ack.data)
    this.clearConnectPromise()
    if (this.renewedWhileConnecting) {
      this.sendActive({ type: 'auth-refresh', relayJwt: this.renewedWhileConnecting })
      this.renewedWhileConnecting = null
    }
  }

  private sendActive(payload: Record<string, unknown>): void {
    if (!this.socket || (this.state !== 'active' && this.state !== 'draining')) {
      throw new Error('relay_control_not_active')
    }
    this.socket.send(JSON.stringify(payload))
  }

  private failProtocol(reason: string | Error): void {
    this.connectReject?.(reason instanceof Error ? reason : new Error(reason))
    this.clearConnectPromise()
    this.socket?.close(MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, String(reason))
  }

  private handleClose(code: number): void {
    const wasConnecting = this.state === 'opening' || this.state === 'proving'
    this.state = 'closed'
    this.liveness.stop()
    if (wasConnecting) {
      this.logConnectFailure(`closed_${code}`)
      this.connectReject?.(
        new RelayControlClosedError(
          code,
          this.controlErrorCode
            ? `relay_control_error_${this.controlErrorCode}`
            : `relay_control_closed_${code}`
        )
      )
      this.clearConnectPromise()
    }
    this.requests.rejectAll(new Error(`relay_control_closed_${code}`))
    this.options.onClose(code)
  }

  private expireConnect(): void {
    if (this.state !== 'opening' && this.state !== 'proving') {
      return
    }
    this.logConnectFailure('timeout')
    this.connectReject?.(new Error('relay_control_connect_timeout'))
    this.clearConnectPromise()
    this.socket?.terminate()
  }

  private logConnectFailure(cause: string): void {
    if (this.connectReject) {
      console.warn(`[relay] control connect failed phase=${this.handshakePhase} cause=${cause}`)
    }
  }

  private clearConnectPromise(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
    this.connectResolve = null
    this.connectReject = null
  }
}

import type {
  PairedE2EEAuthReply,
  PairedE2EEClientHandshake
} from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { resolveWebRuntimeAuthRejection } from '../security/web-runtime-auth-verdict'
import {
  createWebRuntimeUnauthorizedError,
  type WebRuntimeAuthFailureReason,
  type WebRuntimeClientError
} from './web-runtime-client-error'
import {
  sealWebRuntimePlanAuth,
  type WebRuntimeConnectionState
} from './web-runtime-connection-frame-router'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { WEB_PAIRED_E2EE_PRIMITIVES } from '../security/web-paired-e2ee-primitives'
import {
  tokenOnlyCredentialSource,
  withWebRuntimeAuthPlan,
  withoutTokenOnKeyedSocket,
  type WebRuntimeAuthPlan,
  type WebRuntimeCredentialSource
} from '../security/web-runtime-credential-source'
import { migrateWebRuntimeToDeviceKey } from '../security/web-runtime-device-key-migration'
import { WebTokenFraming } from '../security/web-token-framing'
import { pairedRuntimeConnectionToken } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'

const UNSUPPORTED_HELLO_CLOSE_CODE = 4001

export type WebRuntimeConnectionLifecycle = {
  onStateChanged?: (state: WebRuntimeConnectionState) => void
  reconnect?: boolean
  credential?: WebRuntimeCredentialSource
  // Why: only the primary socket registers a key; helper sockets reuse it once active.
  allowKeyMigration?: boolean
  assertCurrent?: () => void
}

/** How one web transport authenticates each socket it opens (token, key, or a key migration). */
export class WebRuntimeConnectionAuth {
  plan: WebRuntimeAuthPlan | null = null
  private readyAccepted = false
  private failureReason: WebRuntimeAuthFailureReason = 'unauthorized'

  private readonly credential: WebRuntimeCredentialSource
  private readonly allowKeyMigration: boolean
  private readonly retryLater: () => void
  private readonly failAuth: (error: WebRuntimeClientError) => void
  private readonly tokenFraming: WebTokenFraming

  constructor(
    connection: PairedRuntimeConnection,
    options: WebRuntimeConnectionLifecycle & {
      // No plan could be built (a migrated pairing whose key store is broken).
      retryLater: () => void
      failAuth: (error: WebRuntimeClientError) => void
    }
  ) {
    // Why: an invalid host key fails construction, not the first connect.
    WEB_PAIRED_E2EE_PRIMITIVES.publicKeyFromBase64(connection.hostPublicKeyB64)
    const deviceToken = pairedRuntimeConnectionToken(connection)
    this.retryLater = options.retryLater
    this.failAuth = options.failAuth
    // Absent: the pairing token over legacy framing, as before device keys.
    this.credential = options.credential ?? tokenOnlyCredentialSource(deviceToken)
    this.allowKeyMigration = options.allowKeyMigration === true
    this.tokenFraming = new WebTokenFraming(
      connection.hostPublicKeyB64,
      this.credential.tryV2Token === true && options.reconnect !== false
    )
  }

  /** Resolves the next plan, then opens; synchronous for a token-only source. */
  open(openSocket: (plan: WebRuntimeAuthPlan) => void, isCurrent = () => true): void {
    withWebRuntimeAuthPlan(
      this.credential,
      this.allowKeyMigration,
      (plan) => {
        if (!isCurrent()) {
          return
        }
        this.plan = plan
        this.readyAccepted = false
        openSocket(plan)
      },
      () => isCurrent() && this.retryLater(),
      (error) => {
        if (!isCurrent()) {
          return
        }
        this.failureReason = error.reason
        this.failAuth(error)
      }
    )
  }

  createHandshake(plan: WebRuntimeAuthPlan): PairedE2EEClientHandshake {
    return this.tokenFraming.createHandshake(plan)
  }

  /** True when this socket only checks a latched host's status, then reconnects. */
  get isCheckingLatchedHost(): boolean {
    return this.tokenFraming.isCheckingLatchedHost
  }

  checkLatchedHostIfPlanned(
    args: Parameters<WebTokenFraming['checkLatchedHostIfPlanned']>[0]
  ): boolean {
    return this.tokenFraming.checkLatchedHostIfPlanned(args)
  }

  async sendAuth(args: {
    handshake: PairedE2EEClientHandshake
    fallbackToken: string
    isCurrent: () => boolean
    send: (frame: string) => void
    fail: (error: unknown) => void
  }): Promise<void> {
    this.readyAccepted = true
    try {
      const frame = await sealWebRuntimePlanAuth(args.handshake, this.plan, args.fallbackToken)
      if (args.isCurrent()) {
        args.send(frame)
      }
    } catch (error) {
      args.fail(error)
    }
  }

  outbound(message: unknown): unknown {
    return withoutTokenOnKeyedSocket(this.plan, message)
  }

  failureError(): WebRuntimeClientError {
    return createWebRuntimeUnauthorizedError(this.failureReason)
  }

  /** True when this socket is a key migration, which then reconnects instead of going live. */
  migrateIfPlanned(args: {
    handshake: PairedE2EEClientHandshake
    beginMigration: () => void
    call: (method: string, params?: unknown) => Promise<RuntimeRpcResponse<unknown>>
    reconnect: () => void
  }): boolean {
    const plan = this.plan
    if (plan?.kind !== 'migrate') {
      return false
    }
    args.beginMigration()
    void migrateWebRuntimeToDeviceKey({
      plan,
      transcriptHashB64: args.handshake.transcriptHashB64(),
      source: this.credential,
      call: args.call
    }).then(args.reconnect)
    return true
  }

  async rejected(
    reply: Extract<PairedE2EEAuthReply, { kind: 'rejected' }>
  ): Promise<{ kind: 'retry' } | { kind: 'failed'; error: WebRuntimeClientError }> {
    // Hosts that predate capabilities on v2 token auth answer bad_auth; reconnect with legacy.
    if (
      reply.errorCode === 'bad_auth' &&
      this.tokenFraming.sentTokenOverV2 &&
      this.tokenFraming.noteV2Refused()
    ) {
      return { kind: 'retry' }
    }
    const outcome = await resolveWebRuntimeAuthRejection(this.plan, reply, this.credential)
    if (outcome.kind === 'retry') {
      return outcome
    }
    this.failureReason = outcome.reason
    return { kind: 'failed', error: this.failureError() }
  }

  socketClosed(closeCode?: number): void {
    // Why: a host that refuses a v2 hello predates device keys; fall back to the token.
    if (this.plan?.kind === 'migrate' && !this.readyAccepted) {
      this.credential.migrationUnavailable()
    }
    const v2Hello = this.tokenFraming.sentTokenOverV2 || this.plan?.kind === 'migrate'
    if (v2Hello && !this.readyAccepted && closeCode === UNSUPPORTED_HELLO_CLOSE_CODE) {
      this.tokenFraming.noteV2Refused()
    }
  }
}

export async function handleRejectedWebRuntimeAuth(
  reply: Parameters<WebRuntimeConnectionAuth['rejected']>[0],
  {
    auth,
    lifecycle,
    getSocket,
    failAuth
  }: {
    auth: WebRuntimeConnectionAuth
    lifecycle: WebRuntimeConnectionLifecycle
    getSocket: () => WebSocket | null
    failAuth: (error: WebRuntimeClientError) => void
  }
): Promise<void> {
  const socket = getSocket()
  lifecycle.assertCurrent?.()
  const outcome = await auth.rejected(reply)
  if (outcome.kind === 'failed') {
    failAuth(outcome.error)
  }
  socket?.close()
}

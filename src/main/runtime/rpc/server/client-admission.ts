import {
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import type { RpcResponse } from '../core'
import {
  isIdleExemptBinaryFrame,
  isIdleExemptControlMessage,
  isIdlePassiveControlSocket,
  isIdlePassiveSocket
} from '../mobile/mobile-socket-idle-passive'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { labMethod, recordLabMessage } from './lab-request-recorder'
import { errorResponse } from '../responses/rpc-response'
import type { WebSocketSourceGuard } from '../transports/websocket/source-admission/ws-network-source-guard'

type SocketCapabilities = Pick<AuthenticatedMobileSocket, 'clientCapabilities'>

/** Whether any client message may run now, and what counts as use when the host asks to exit idle. */
export class ClientAdmission {
  private requestsInFlight = 0
  private lastRequestAt = Date.now()
  // Set once an idle stop commits: from then on no client message is dispatched.
  private idleStopFenced = false

  constructor(
    /** An update candidate answers no client and names no runtime until its cutover commits. */
    private candidateFenced: boolean,
    private readonly host: {
      runtimeId: () => string
      isStreamingMethod: (method: string) => boolean
    }
  ) {}

  get isFenced(): boolean {
    return this.idleStopFenced || this.candidateFenced
  }

  get isCandidate(): boolean {
    return this.candidateFenced
  }

  /** False when the candidate was already open. */
  openCandidate(): boolean {
    const opened = this.candidateFenced
    this.candidateFenced = false
    return opened
  }

  /** True when nothing a client sent is still running. */
  fenceForIdleStop(): boolean {
    this.idleStopFenced = true
    return this.requestsInFlight === 0
  }

  readRequestActivity(): { requestsInFlight: number; lastRequestAt: number } {
    return { requestsInFlight: this.requestsInFlight, lastRequestAt: this.lastRequestAt }
  }

  /** A passive watcher's requests are not use either, or opening one would reset the idle clock.
   *  A passive control socket's are, except its heartbeat, declarations and streams. */
  trackSocketRequest(
    socket: SocketCapabilities,
    plaintext: string,
    reply: (response: string) => void,
    work: () => Promise<void>
  ): Promise<void> {
    if (this.isFenced) {
      reply(JSON.stringify(this.refusal(plaintext)))
      return Promise.resolve()
    }
    const exempt = isIdleExemptControlMessage(plaintext, this.host.isStreamingMethod)
    const control = isIdlePassiveControlSocket(socket)
    const kind = `${isIdlePassiveSocket(socket) ? 'watcher' : control ? 'control' : 'plain'}${exempt ? '-exempt' : '-use'}`
    const name = labMethod(plaintext)
    const startedAt = performance.timeOrigin + performance.now()
    recordLabMessage(kind, name)
    const recorded = (): Promise<void> =>
      work().finally(() => recordLabMessage(`${kind}-end`, name, startedAt))
    if (isIdlePassiveSocket(socket) || (control && exempt)) {
      return recorded()
    }
    return this.trackRequest(recorded)
  }

  /** Counts a client message for idle exit, from receipt until its dispatch settles. */
  trackRequest<T>(work: () => Promise<T>): Promise<T> {
    this.requestsInFlight += 1
    this.lastRequestAt = Date.now()
    return work().finally(() => {
      this.requestsInFlight -= 1
      this.lastRequestAt = Date.now()
    })
  }

  /** Binary frames are client data (terminal input, uploads), so they are use on every socket;
   *  a passive socket's channel Close ends a stream and is not. */
  noteBinaryFrame(
    socket: SocketCapabilities | undefined,
    bytes: Uint8Array<ArrayBufferLike>
  ): void {
    recordLabMessage(
      isIdleExemptBinaryFrame(socket, bytes) ? 'binary-exempt' : 'binary-use',
      `${bytes[0]}-${bytes[2]}-${bytes[8]}-${bytes[10]}-${bytes.length}`
    )
    if (!isIdleExemptBinaryFrame(socket, bytes)) {
      this.lastRequestAt = Date.now()
    }
  }

  /** A fenced candidate accepts no connection: the handshake alone would start client-visible work. */
  guardSources(guard: WebSocketSourceGuard | null): { sourceGuard?: WebSocketSourceGuard } {
    if (!this.candidateFenced) {
      return guard ? { sourceGuard: guard } : {}
    }
    return {
      sourceGuard: {
        admit: (address) => !this.candidateFenced && (guard?.admit(address) ?? true)
      }
    }
  }

  /** The answer to a message that arrived while admission is fenced; never dispatched. */
  refusal(rawMessage: string): RpcResponse {
    let id = 'unknown'
    try {
      const parsed: unknown = JSON.parse(rawMessage)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'id' in parsed &&
        typeof parsed.id === 'string' &&
        parsed.id.length > 0
      ) {
        id = parsed.id
      }
    } catch {}
    if (this.candidateFenced) {
      // No runtime id: a client waiting on a restart must not read this build as the new server yet.
      return errorResponse(
        id,
        { runtimeId: '' },
        'runtime_unavailable',
        'This server is still completing an update; retry shortly.'
      )
    }
    const meta = { runtimeId: this.host.runtimeId() }
    return errorResponse(id, meta, RUNTIME_IDLE_STOPPED_ERROR_CODE, RUNTIME_IDLE_STOPPED_MESSAGE)
  }
}

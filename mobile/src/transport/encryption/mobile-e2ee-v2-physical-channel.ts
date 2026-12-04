import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue
} from '../../../../src/shared/network/websocket/ws-outbound-backpressure-queue'
import {
  classifyPairedE2EEV2AuthReply,
  pairedE2EEV2DeviceKeyAuth,
  pairedE2EEV2TokenAuth
} from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import type { PairedE2EEV2ClientSession as MobileE2EEV2ClientSession } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-v2-client-session'
import { WsInboundMessageQueue } from '../../../../src/shared/network/websocket/ws-inbound-message-queue'
import { inflateMobileCompressedFrame } from './compressed-frame-inflate'
import { websocketPayloadToUint8, websocketPayloadToUint8Sync } from './websocket-payload-bytes'

function utf8ByteLengthFast(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      bytes += 4
      index += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

type ChannelState = 'awaiting-ready' | 'awaiting-authenticated' | 'ready'
type OutboundItem = { kind: 'text'; plaintext: string } | { kind: 'binary'; plaintext: Uint8Array }

// Match desktop E2EEChannel: tolerate isolated noise, fail fast on counter desync instead of waiting for liveness timeout.
const MAX_CONSECUTIVE_DECRYPT_FAILURES = 5

export class MobileE2EEAuthenticationError extends Error {
  constructor(
    readonly code?: string,
    readonly deviceId?: string
  ) {
    super(
      code ? `E2EE device authentication rejected (${code})` : 'E2EE device authentication rejected'
    )
  }
}

export type MobileE2EEV2AuthCredential =
  | { kind: 'token'; deviceToken: string }
  | { kind: 'device-key'; deviceId: string; signProof: (transcriptHashB64: string) => string }

export type MobileE2EEV2Socket = {
  readonly OPEN: number
  readonly readyState: number
  readonly bufferedAmount: number
  send: (frame: string | Uint8Array) => void
}

export class MobileE2EEV2PhysicalChannel {
  private state: ChannelState = 'awaiting-ready'
  private generation = 0
  private consecutiveDecryptFailures = 0
  private readonly inbound: WsInboundMessageQueue
  private readonly outboundQueue: WsOutboundBackpressureQueue<OutboundItem>

  private readonly authCredential: MobileE2EEV2AuthCredential

  constructor(
    private readonly args: {
      session: MobileE2EEV2ClientSession
      socket: MobileE2EEV2Socket
      deviceToken?: string
      authCredential?: MobileE2EEV2AuthCredential
      decodeBinary: (raw: unknown) => Promise<Uint8Array | null>
      onReadyAccepted?: () => void
      onAuthenticated: () => void
      onText: (plaintext: string) => void
      onBinary: (plaintext: Uint8Array) => void
      onError: (error: Error) => void
    }
  ) {
    this.authCredential = args.authCredential ?? {
      kind: 'token',
      deviceToken: args.deviceToken ?? ''
    }
    this.inbound = new WsInboundMessageQueue(
      (raw) => this.processMessage(raw, this.generation),
      (error) => args.onError(error instanceof Error ? error : new Error(String(error)))
    )
    this.outboundQueue = createWsOutboundBackpressureQueue<OutboundItem>({
      // Why: encryption happens only when an admitted item reaches the wire,
      // so a bounded-queue rejection cannot burn an ordered v2 counter.
      send: (item) => {
        args.socket.send(
          item.kind === 'text'
            ? args.session.sealText(item.plaintext)
            : args.session.sealBinary(item.plaintext)
        )
      },
      byteLengthOf: (item) =>
        (item.kind === 'text' ? utf8ByteLengthFast(item.plaintext) : item.plaintext.length) + 82,
      getBufferedAmount: () => args.socket.bufferedAmount,
      isWritable: () => args.socket.readyState === args.socket.OPEN,
      onOverflow: () => args.onError(new Error('E2EE v2 outbound buffer overflow'))
    })
  }

  start(): void {
    this.args.socket.send(JSON.stringify(this.args.session.hello))
  }

  handleMessage(raw: unknown): Promise<void> {
    return this.inbound.enqueue(raw)
  }

  sendText(plaintext: string): boolean {
    return this.enqueueReady({ kind: 'text', plaintext })
  }

  // Pipeline post-auth RPCs right behind e2ee_auth (counter 0) in the same flight; desktop E2EEChannel activates synchronously on counter 0.
  sendEarlyText(plaintext: string): boolean {
    if (this.state !== 'awaiting-authenticated' && this.state !== 'ready') {
      return false
    }
    this.outboundQueue.enqueue({ kind: 'text', plaintext })
    return true
  }

  sendBinary(plaintext: Uint8Array): boolean {
    return this.enqueueReady({ kind: 'binary', plaintext })
  }

  getTranscriptHashB64(): string | null {
    return this.args.session.isReady ? this.args.session.transcriptHashB64 : null
  }

  getAuthKind(): 'token' | 'device-key' {
    return this.authCredential.kind
  }

  dispose(): void {
    this.generation++
    this.consecutiveDecryptFailures = 0
    this.inbound.dispose()
    this.outboundQueue.dispose()
  }

  private async processMessage(raw: unknown, generation: number): Promise<void> {
    if (generation !== this.generation) {
      return
    }
    if (this.state === 'awaiting-ready') {
      this.acceptReady(raw)
      return
    }

    const plaintext =
      typeof raw === 'string'
        ? this.args.session.openText(raw)
        : await this.openBinary(raw, generation)
    if (generation !== this.generation) {
      return
    }
    if (plaintext === null) {
      if (this.state === 'awaiting-authenticated') {
        throw new Error('E2EE v2 authentication decryption failed')
      }
      if (++this.consecutiveDecryptFailures >= MAX_CONSECUTIVE_DECRYPT_FAILURES) {
        throw new Error('Too many E2EE v2 decryption failures')
      }
      return
    }
    this.consecutiveDecryptFailures = 0
    if (this.state === 'awaiting-authenticated') {
      if (typeof plaintext !== 'string') {
        throw new Error('Invalid E2EE v2 authenticated response')
      }
      const reply = this.classifyAuthReply(plaintext)
      if (reply.kind === 'rejected') {
        throw new MobileE2EEAuthenticationError(
          reply.errorCode ?? undefined,
          reply.errorDeviceId ?? undefined
        )
      }
      if (reply.kind !== 'authenticated') {
        throw new Error('Invalid E2EE v2 authenticated response')
      }
      this.state = 'ready'
      this.args.onAuthenticated()
    } else if (typeof plaintext === 'string') {
      this.args.onText(plaintext)
    } else {
      const inflated = inflateMobileCompressedFrame(plaintext)
      if (inflated?.kind === 'text') {
        this.args.onText(inflated.text)
      } else {
        this.args.onBinary(inflated?.bytes ?? plaintext)
      }
    }
  }

  private acceptReady(raw: unknown): void {
    if (typeof raw !== 'string') {
      throw new Error('Expected plaintext E2EE v2 ready')
    }
    let ready: unknown
    try {
      ready = JSON.parse(raw)
    } catch {
      throw new Error('Invalid E2EE v2 ready JSON')
    }
    if (!this.args.session.acceptReady(ready)) {
      throw new Error('Invalid E2EE v2 ready')
    }
    this.state = 'awaiting-authenticated'
    const transcriptHashB64 = this.args.session.transcriptHashB64
    const authPayload =
      this.authCredential.kind === 'device-key'
        ? pairedE2EEV2DeviceKeyAuth(
            transcriptHashB64,
            this.authCredential.deviceId,
            this.authCredential.signProof(transcriptHashB64)
          )
        : pairedE2EEV2TokenAuth(transcriptHashB64, this.authCredential.deviceToken)
    this.outboundQueue.enqueue({
      kind: 'text',
      plaintext: JSON.stringify(authPayload)
    })
    // Fire after counter 0 (e2ee_auth) is queued so pipelined RPCs strictly follow auth.
    this.args.onReadyAccepted?.()
  }

  private openBinary(
    raw: unknown,
    generation: number
  ): Uint8Array | null | Promise<Uint8Array | null> {
    if (this.args.decodeBinary === websocketPayloadToUint8) {
      const sync = websocketPayloadToUint8Sync(raw)
      if (sync !== undefined) {
        return sync ? this.args.session.openBinary(sync) : null
      }
    }
    return this.openBinaryAsync(raw, generation)
  }

  private async openBinaryAsync(raw: unknown, generation: number): Promise<Uint8Array | null> {
    const bytes = await this.args.decodeBinary(raw)
    if (!bytes || generation !== this.generation) {
      return null
    }
    return this.args.session.openBinary(bytes)
  }

  private classifyAuthReply(plaintext: string) {
    try {
      return classifyPairedE2EEV2AuthReply(
        JSON.parse(plaintext),
        this.args.session.transcriptHashB64
      )
    } catch {
      return { kind: 'invalid' as const }
    }
  }

  private enqueueReady(item: OutboundItem): boolean {
    if (this.state !== 'ready') {
      return false
    }
    this.outboundQueue.enqueue(item)
    return true
  }
}

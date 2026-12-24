import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gzipSync } from 'node:zlib'
import nacl from 'tweetnacl'
import type { WebSocket } from 'ws'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake,
  type MobileE2EEV2Hello,
  type MobileE2EEV2Ready
} from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-contract'
import {
  openMobileE2EEV2Frame,
  sealMobileE2EEV2Frame
} from '../../../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-framing'
import {
  deriveSharedKey,
  encrypt
} from '../../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import type { RpcBinarySender, RpcBinarySendResult } from '../../transports/rpc-binary-sender'
import { E2EEChannel } from './e2ee-channel'
import { compressMobileE2EEV2Item } from './mobile-e2ee-v2-compressed-frame'
import { desktopMobileE2EEV2OutboundItemBytes } from './mobile-e2ee-v2-desktop-outbound'
import { COMPRESSED_FRAMES_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-compressed-frame'
import { deriveMobileE2EEV2KeySchedule } from '../../../../../shared/remote-runtime/e2ee/node/mobile-e2ee-v2-node-key-schedule'

const server = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(1))
const client = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(2))

function createMockWs() {
  const sent: { data: string | Buffer; options?: { binary?: boolean } }[] = []
  return {
    OPEN: 1 as const,
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn((data: string | Buffer, options?: { binary?: boolean }) => {
      sent.push({ data, options })
    }),
    sent
  }
}

function hello(transport: 'relay' | 'direct' = 'relay'): MobileE2EEV2Hello {
  return {
    type: 'e2ee_hello',
    v: 2,
    clientPublicKeyB64: Buffer.from(client.publicKey).toString('base64'),
    clientNonceB64: Buffer.from(new Uint8Array(32).fill(3)).toString('base64'),
    capabilities: { framing: [2], payloadKinds: ['text', 'binary'] },
    context:
      transport === 'relay'
        ? {
            protocol: 'orca-mobile-e2ee',
            initiator: 'mobile',
            responder: 'desktop',
            transport: 'relay',
            relayHostId: 'AbCdEf0123_-xyZ9'
          }
        : {
            protocol: 'orca-mobile-e2ee',
            initiator: 'mobile',
            responder: 'desktop',
            transport: 'direct'
          }
  }
}

function setup(transport: 'relay' | 'direct' = 'relay') {
  const ws = createMockWs()
  const onReady = vi.fn()
  const onError = vi.fn()
  const resolveAuthenticatedDevice = vi.fn((token: string) =>
    token === 'valid-token'
      ? {
          deviceId: 'device-1',
          deviceToken: token,
          scope: 'mobile' as const,
          clientId: token,
          callerFingerprint: 'test-fingerprint',
          credentialRevision: 0
        }
      : null
  )
  const channel = new E2EEChannel(ws as unknown as WebSocket, {
    serverSecretKey: server.secretKey,
    resolveAuthenticatedDevice,
    onReady,
    onError,
    transportContext:
      transport === 'relay'
        ? { transport: 'relay', relayHostId: 'AbCdEf0123_-xyZ9' }
        : { transport: 'direct' },
    requireV2: transport === 'relay'
  })
  return { ws, channel, onReady, onError, resolveAuthenticatedDevice }
}

function startV2(ctx: ReturnType<typeof setup>, transport: 'relay' | 'direct' = 'relay') {
  const clientHello = hello(transport)
  ctx.channel.handleRawMessage(JSON.stringify(clientHello))
  const ready = JSON.parse(ctx.ws.sent[0]!.data.toString()) as MobileE2EEV2Ready
  const handshake = validateMobileE2EEV2Handshake(clientHello, ready)!
  const schedule = deriveMobileE2EEV2KeySchedule({
    sharedSecret: deriveSharedKey(client.secretKey, server.publicKey),
    transcript: encodeMobileE2EEV2Transcript(handshake),
    clientNonce: handshake.clientNonce,
    desktopNonce: handshake.desktopNonce
  })
  return { ready, schedule }
}

function clientText(
  plaintext: string,
  schedule: ReturnType<typeof startV2>['schedule'],
  counter: bigint
): string {
  const frame = sealMobileE2EEV2Frame({
    payload: new TextEncoder().encode(plaintext),
    key: schedule.mobileToDesktopKey,
    sessionId: schedule.sessionId,
    direction: 'mobile-to-desktop',
    payloadKind: 'text',
    counter
  })
  return Buffer.from(frame).toString('base64')
}

function openServerFrame(
  frame: string | Buffer,
  kind: 'text' | 'binary',
  schedule: ReturnType<typeof startV2>['schedule'],
  counter: bigint
): Uint8Array | null {
  return openMobileE2EEV2Frame({
    frame: typeof frame === 'string' ? Buffer.from(frame, 'base64') : frame,
    key: schedule.desktopToMobileKey,
    sessionId: schedule.sessionId,
    direction: 'desktop-to-mobile',
    payloadKind: kind,
    expectedCounter: counter
  })
}

function authenticate(
  ctx: ReturnType<typeof setup>,
  schedule: ReturnType<typeof startV2>['schedule']
) {
  const transcriptHashB64 = Buffer.from(schedule.transcriptHash).toString('base64')
  ctx.channel.handleRawMessage(
    clientText(
      JSON.stringify({
        type: 'e2ee_auth',
        v: 2,
        transcriptHashB64,
        deviceToken: 'valid-token'
      }),
      schedule,
      0n
    )
  )
}

function readRequestMethod(request: string): string {
  const parsed: unknown = JSON.parse(request)
  return typeof parsed === 'object' &&
    parsed !== null &&
    'method' in parsed &&
    typeof parsed.method === 'string'
    ? parsed.method
    : 'unknown'
}

describe('E2EEChannel v2', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('rejects a captured authenticated mutating trace on a fresh socket', () => {
    const first = setup()
    const firstHandshake = startV2(first)
    const transcriptHashB64 = Buffer.from(firstHandshake.schedule.transcriptHash).toString('base64')
    const capturedAuth = clientText(
      JSON.stringify({ type: 'e2ee_auth', v: 2, transcriptHashB64, deviceToken: 'valid-token' }),
      firstHandshake.schedule,
      0n
    )
    const capturedMutation = clientText(
      JSON.stringify({ method: 'device.remove', params: { deviceId: 'device-1' } }),
      firstHandshake.schedule,
      1n
    )
    const firstMutation = vi.fn()
    first.channel.onMessage(firstMutation)
    first.channel.handleRawMessage(capturedAuth)
    first.channel.handleRawMessage(capturedMutation)
    expect(firstMutation).toHaveBeenCalledOnce()

    const second = setup()
    startV2(second)
    const replayedMutation = vi.fn()
    second.channel.onMessage(replayedMutation)
    second.channel.handleRawMessage(capturedAuth)
    second.channel.handleRawMessage(capturedMutation)
    expect(second.onError).toHaveBeenCalledWith(
      4003,
      'Decryption failed before authentication',
      'decrypt'
    )
    expect(second.resolveAuthenticatedDevice).not.toHaveBeenCalled()
    expect(replayedMutation).not.toHaveBeenCalled()
  })

  it('closes direct v2 awaiting_auth decrypt failures with 4003 instead of 4001', () => {
    const textCtx = setup('direct')
    startV2(textCtx, 'direct')
    textCtx.channel.handleRawMessage('corrupt-post-ready-frame')
    expect(textCtx.onError).toHaveBeenCalledWith(
      4003,
      'Decryption failed before authentication',
      'decrypt'
    )
    expect(textCtx.resolveAuthenticatedDevice).not.toHaveBeenCalled()

    const binaryCtx = setup('direct')
    startV2(binaryCtx, 'direct')
    binaryCtx.channel.handleRawMessage(new Uint8Array([1, 2, 3, 4]))
    expect(binaryCtx.onError).toHaveBeenCalledWith(
      4003,
      'Decryption failed before authentication',
      'decrypt'
    )
    expect(binaryCtx.resolveAuthenticatedDevice).not.toHaveBeenCalled()
  })

  it('still closes with 4001 on v2 credential rejection and legacy awaiting_auth decrypt failure', () => {
    const v2BadCred = setup('direct')
    const { schedule } = startV2(v2BadCred, 'direct')
    const transcriptHashB64 = Buffer.from(schedule.transcriptHash).toString('base64')
    v2BadCred.channel.handleRawMessage(
      clientText(
        JSON.stringify({ type: 'e2ee_auth', v: 2, transcriptHashB64, deviceToken: 'bad-token' }),
        schedule,
        0n
      )
    )
    expect(v2BadCred.onError).toHaveBeenCalledWith(4001, 'Unauthorized', 'unauthorized')

    const legacy = setup('direct')
    legacy.channel.handleRawMessage(
      JSON.stringify({
        type: 'e2ee_hello',
        publicKeyB64: Buffer.from(client.publicKey).toString('base64')
      })
    )
    legacy.channel.handleRawMessage('corrupt-legacy-auth-frame')
    expect(legacy.onError).toHaveBeenCalledWith(4001, 'Unauthorized', 'decrypt')
  })

  it('preserves one queued counter order across text and binary replies', () => {
    const ctx = setup()
    const { schedule } = startV2(ctx)
    authenticate(ctx, schedule)
    ctx.ws.bufferedAmount = 9 * 1024 * 1024
    ctx.channel.onMessage((_request, textReply, binaryReply) => {
      textReply('one')
      binaryReply(new Uint8Array([2]))
    })
    ctx.channel.handleRawMessage(clientText('{"method":"status.get"}', schedule, 1n))
    expect(ctx.ws.sent).toHaveLength(2)

    ctx.ws.bufferedAmount = 0
    vi.runOnlyPendingTimers()
    expect(
      new TextDecoder().decode(openServerFrame(ctx.ws.sent[2]!.data, 'text', schedule, 1n)!)
    ).toBe('one')
    expect(openServerFrame(ctx.ws.sent[3]!.data, 'binary', schedule, 2n)).toEqual(
      new Uint8Array([2])
    )
    expect(ctx.ws.sent[3]!.options).toEqual({ binary: true })
  })

  it('drops a backlogged lossy binary reply without spending a counter, then sends once drained', () => {
    const ctx = setup()
    const { schedule } = startV2(ctx)
    authenticate(ctx, schedule)
    ctx.ws.bufferedAmount = 9 * 1024 * 1024
    const accepted: RpcBinarySendResult[] = []
    ctx.channel.onMessage((_request, _textReply, binaryReply) => {
      accepted.push(binaryReply(new Uint8Array([1]), { dropWhenBacklogged: true }))
    })
    ctx.channel.handleRawMessage(clientText('{"method":"browser.screencast"}', schedule, 1n))
    ctx.ws.bufferedAmount = 0
    vi.runOnlyPendingTimers()
    expect(ctx.ws.sent).toHaveLength(2)

    ctx.channel.handleRawMessage(clientText('{"method":"browser.screencast"}', schedule, 2n))
    expect(accepted).toEqual(['backlogged', true])
    expect(openServerFrame(ctx.ws.sent[2]!.data, 'binary', schedule, 1n)).toEqual(
      new Uint8Array([1])
    )
  })

  it('keeps a binary frame plain when the 6-byte compressed header would make it larger than the payload', () => {
    const base = new Uint8Array(2048)
    let state = 1
    for (let i = 0; i < base.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      base[i] = state >>> 24
    }
    // Find a prefix length where this runtime's zlib shrinks by 1..5 bytes so the 6-byte header would grow the frame.
    let boundaryPayload: Uint8Array | undefined
    for (let zeros = 1; zeros <= 200; zeros++) {
      const payload = base.slice()
      payload.fill(0, 0, zeros)
      const gzipped = gzipSync(payload, { level: 1 })
      if (gzipped.byteLength < payload.byteLength && gzipped.byteLength + 6 > payload.byteLength) {
        boundaryPayload = payload
        break
      }
    }
    expect(boundaryPayload).toBeDefined()
    const plain = { kind: 'binary' as const, plaintext: boundaryPayload! }
    expect(
      compressMobileE2EEV2Item(plain, [COMPRESSED_FRAMES_CLIENT_CAPABILITY], { compressible: true })
    ).toBe(plain)
  })

  it('parks bulk replies above 512 KiB bufferedAmount and drains high-priority probes/actions ahead of bulk with monotonic counters', () => {
    const ctx = setup()
    const { schedule } = startV2(ctx)
    authenticate(ctx, schedule)
    ctx.ws.bufferedAmount = 512 * 1024 + 1
    ctx.channel.onMessage((request, textReply) => {
      textReply(`reply:${readRequestMethod(request)}`)
    })

    ctx.channel.handleRawMessage(clientText('{"id":"req-1","method":"worktree.ps"}', schedule, 1n))
    ctx.channel.handleRawMessage(
      clientText('{"id":"req-2","method":"agentSession.history"}', schedule, 2n)
    )
    ctx.channel.handleRawMessage(clientText('{"id":"req-3","method":"status.get"}', schedule, 3n))
    ctx.channel.handleRawMessage(
      clientText('{"id":"req-4","method":"agentSession.send"}', schedule, 4n)
    )
    expect(ctx.ws.sent).toHaveLength(2)

    ctx.ws.bufferedAmount = 0
    vi.runOnlyPendingTimers()

    expect(ctx.ws.sent).toHaveLength(6)
    const decoded = [1n, 2n, 3n, 4n].map((counter, idx) =>
      new TextDecoder().decode(
        openServerFrame(ctx.ws.sent[2 + idx]!.data, 'text', schedule, counter)!
      )
    )
    expect(decoded).toEqual([
      'reply:status.get',
      'reply:agentSession.send',
      'reply:worktree.ps',
      'reply:agentSession.history'
    ])
  })

  it('keeps monotonic counters when a high-priority reply sends directly while bulk frames remain parked', () => {
    const ctx = setup()
    const { schedule } = startV2(ctx)
    authenticate(ctx, schedule)
    ctx.ws.bufferedAmount = 512 * 1024 + 1
    ctx.channel.onMessage((request, textReply) => {
      textReply(`reply:${readRequestMethod(request)}`)
    })

    ctx.channel.handleRawMessage(clientText('{"id":"req-1","method":"worktree.ps"}', schedule, 1n))
    expect(ctx.ws.sent).toHaveLength(2)

    // Wire drains before the poll timer fires; high-priority status.get sends immediately at counter 1.
    ctx.ws.bufferedAmount = 0
    ctx.channel.handleRawMessage(clientText('{"id":"req-2","method":"status.get"}', schedule, 2n))
    expect(ctx.ws.sent).toHaveLength(3)

    vi.runOnlyPendingTimers()
    expect(ctx.ws.sent).toHaveLength(4)
    expect(
      new TextDecoder().decode(openServerFrame(ctx.ws.sent[2]!.data, 'text', schedule, 1n)!)
    ).toBe('reply:status.get')
    expect(
      new TextDecoder().decode(openServerFrame(ctx.ws.sent[3]!.data, 'text', schedule, 2n)!)
    ).toBe('reply:worktree.ps')
  })

  it('bounds sealed binary frames to the 8 MiB Relay wire limit including the 82-byte v2 envelope', () => {
    const maxFittingPlaintext = new Uint8Array(8_388_608 - 82)
    const oversizeWithEnvelope = new Uint8Array(8_388_608 - 82 + 1)

    expect(
      desktopMobileE2EEV2OutboundItemBytes({ kind: 'binary', plaintext: maxFittingPlaintext })
    ).toBe(8_388_608)
    expect(
      desktopMobileE2EEV2OutboundItemBytes({ kind: 'binary', plaintext: oversizeWithEnvelope })
    ).toBe(Number.POSITIVE_INFINITY)

    const ctx = setup()
    const { schedule } = startV2(ctx)
    authenticate(ctx, schedule)
    const accepted: RpcBinarySendResult[] = []
    ctx.channel.onMessage((_request, _textReply, binaryReply) => {
      accepted.push(binaryReply(oversizeWithEnvelope))
    })
    ctx.channel.handleRawMessage(
      clientText('{"id":"req-1","method":"browser.screencast"}', schedule, 1n)
    )
    expect(accepted).toEqual([false])
    expect(ctx.ws.sent).toHaveLength(2)
    expect(ctx.onError).toHaveBeenCalledWith(1013, 'Outbound reply buffer overflow')
  })

  it('compresses an 8 MiB compressible binary reply before enforcing the 8 MiB sealed wire cap', () => {
    const ctx = setup()
    const { schedule } = startV2(ctx)
    authenticate(ctx, schedule)
    ctx.channel.capabilitySource.replace([COMPRESSED_FRAMES_CLIENT_CAPABILITY])
    const accepted: RpcBinarySendResult[] = []
    ctx.channel.onMessage((_request, _textReply, binaryReply) => {
      accepted.push(
        binaryReply(new Uint8Array(8_388_608), {
          compressible: true
        })
      )
    })
    ctx.channel.handleRawMessage(
      clientText('{"id":"req-1","method":"terminal.subscribe"}', schedule, 1n)
    )
    expect(accepted).toEqual([true])
    expect(ctx.onError).not.toHaveBeenCalled()
    expect(ctx.ws.sent).toHaveLength(3)
  })

  it('classifies shared-link replies per frame so opening method never leaks priority across relayed text, streams, or binary', () => {
    const ctx = setup()
    const { schedule } = startV2(ctx)
    authenticate(ctx, schedule)
    ctx.ws.bufferedAmount = 512 * 1024 + 1

    const replies = new Map<
      string,
      { text: (response: string, method?: string) => void; binary: RpcBinarySender }
    >()
    ctx.channel.onMessage((request, textReply, binaryReply) => {
      replies.set(readRequestMethod(request), { text: textReply, binary: binaryReply })
    })

    // Simulate two relay links: one opened by high-priority status.get, one by normal worktree.ps.
    ctx.channel.handleRawMessage(clientText('{"id":"req-1","method":"status.get"}', schedule, 1n))
    ctx.channel.handleRawMessage(clientText('{"id":"req-2","method":"worktree.ps"}', schedule, 2n))
    const statusOpened = replies.get('status.get')!
    const bulkOpened = replies.get('worktree.ps')!

    // Relayed bulk text, stream event, and binary sent on the status.get-opened link must stay normal.
    statusOpened.text('relayed:worktree.ps', 'worktree.ps')
    statusOpened.text('relayed:stream', 'other')
    statusOpened.binary(new Uint8Array([9]), { method: 'other' })
    // Relayed high-priority probe sent on the worktree.ps-opened link must still jump ahead.
    bulkOpened.text('relayed:status.get', 'status.get')
    statusOpened.text('relayed:agentSession.send', 'agentSession.send')
    expect(ctx.ws.sent).toHaveLength(2)

    ctx.ws.bufferedAmount = 0
    vi.runOnlyPendingTimers()

    expect(ctx.ws.sent).toHaveLength(7)
    expect(
      new TextDecoder().decode(openServerFrame(ctx.ws.sent[2]!.data, 'text', schedule, 1n)!)
    ).toBe('relayed:status.get')
    expect(
      new TextDecoder().decode(openServerFrame(ctx.ws.sent[3]!.data, 'text', schedule, 2n)!)
    ).toBe('relayed:agentSession.send')
    expect(
      new TextDecoder().decode(openServerFrame(ctx.ws.sent[4]!.data, 'text', schedule, 3n)!)
    ).toBe('relayed:worktree.ps')
    expect(
      new TextDecoder().decode(openServerFrame(ctx.ws.sent[5]!.data, 'text', schedule, 4n)!)
    ).toBe('relayed:stream')
    expect(openServerFrame(ctx.ws.sent[6]!.data, 'binary', schedule, 5n)).toEqual(
      new Uint8Array([9])
    )
  })

  it('preserves the 8 MiB legacy binary admission limit separately from the v2 envelope cap', () => {
    const ctx = setup('direct')
    const key = deriveSharedKey(client.secretKey, server.publicKey)
    const publicKeyB64 = Buffer.from(client.publicKey).toString('base64')
    ctx.channel.handleRawMessage(JSON.stringify({ type: 'e2ee_hello', publicKeyB64 }))
    ctx.channel.handleRawMessage(encrypt('{"type":"e2ee_auth","deviceToken":"valid-token"}', key))
    const accepted: RpcBinarySendResult[] = []
    ctx.channel.onMessage((_req, _text, binary) => {
      accepted.push(binary(new Uint8Array(8_388_608 - 60)), binary(new Uint8Array(8_388_608 + 1)))
    })
    ctx.channel.handleRawMessage(encrypt('{"id":"req-1","method":"browser.screencast"}', key))
    expect(accepted).toEqual([true, false])
    expect(ctx.ws.sent).toHaveLength(3)
    expect(ctx.onError).toHaveBeenCalledWith(1013, 'Outbound reply buffer overflow')
  })
})

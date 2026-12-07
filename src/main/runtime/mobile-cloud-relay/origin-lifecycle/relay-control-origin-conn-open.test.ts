import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { RELAY_HOST_DATA_GENERATION_HEADER } from '../../../../shared/remote-runtime/relay/mobile-relay-phone-protocol'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import type { RelayAssignment } from '../director/relay-http-client'
import { RelayControlOrigin } from './relay-control-origin'

// STA-16064: ws dispatches every frame of one TCP read before any microtask runs, so a conn-open
// that shares a read with host-hello-ack reaches the origin before `await control.connect()`
// resumes and activates that control. The data dial must still use that control's path and
// generation.

const PRIMARY = 'https://primary.example.test'
const ALTERNATE = 'https://alternate.example.test'
const encoder = new TextEncoder()
const hostKeys = nacl.box.keyPair()
const RELAY_HOST_ID = 'host-0000000001'
const RESUME_SECRET = 'A'.repeat(43)
// Fixed clock: challenge and lease timestamps never depend on the time of day.
const NOW = 1_800_000_000_000

class FakeControlSocket extends EventEmitter {
  readonly OPEN = 1
  readonly CLOSED = 3
  readyState = 0
  readonly sent: string[] = []

  constructor(readonly url: string) {
    super()
  }

  send(data: string): void {
    this.sent.push(data)
  }

  ping(): void {}

  close(code = 1000): void {
    this.shut(code)
  }

  terminate(): void {
    this.shut(1006)
  }

  open(): void {
    this.readyState = this.OPEN
    this.emit('open')
  }

  // Several frames of one TCP read: all emitted in the same turn, as ws does.
  deliver(...frames: unknown[]): void {
    for (const frame of frames) {
      this.emit('message', Buffer.from(JSON.stringify(frame)), false)
    }
  }

  private shut(code: number): void {
    if (this.readyState === this.CLOSED) {
      return
    }
    this.readyState = this.CLOSED
    this.emit('close', code)
  }
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, false)
  return bytes
}

function uint64(value: number): Uint8Array {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), false)
  return bytes
}

function field(name: string, value: Uint8Array): Uint8Array {
  const encodedName = encoder.encode(name)
  return concat([uint32(encodedName.byteLength), encodedName, uint32(value.byteLength), value])
}

// A valid edge challenge on `origin`: a race leg claims its win here; a failover's accepts its resume.
function challenge(origin: string, resumeFrom?: number): Record<string, unknown> {
  const relayKeys = nacl.box.keyPair()
  const nonce = randomBytes(24)
  const issuedAt = Date.now()
  const expiresAt = issuedAt + 10_000
  const challengeId = 'challenge-1'
  const transcript = concat([
    field('protocol', encoder.encode('orca-relay-host-proof/v1')),
    field('version', new Uint8Array([1])),
    field('relayOrigin', encoder.encode(origin)),
    field('relayEphemeralPublicKey', relayKeys.publicKey),
    field('challengeNonce', nonce),
    field('challengeId', encoder.encode(challengeId)),
    field('issuedAt', uint64(issuedAt)),
    field('expiresAt', uint64(expiresAt)),
    field('userId', encoder.encode('user-1')),
    field('profileId', encoder.encode('profile-1')),
    field('organizationId', encoder.encode('org-1')),
    field('relayHostId', encoder.encode(RELAY_HOST_ID)),
    field('hostPublicKey', hostKeys.publicKey),
    field('assignmentEpoch', uint64(3)),
    field('previousGeneration', resumeFrom === undefined ? new Uint8Array() : uint64(resumeFrom)),
    field('resumeRequested', new Uint8Array([resumeFrom === undefined ? 0 : 1]))
  ])
  const plaintext = concat([
    encoder.encode('orca-relay-host-challenge/v1\0'),
    uint32(transcript.byteLength),
    transcript,
    randomBytes(32)
  ])
  return {
    type: 'host-challenge',
    challengeId,
    relayEphemeralPublicKeyB64: Buffer.from(relayKeys.publicKey).toString('base64'),
    nonceB64: nonce.toString('base64'),
    ciphertextB64: Buffer.from(
      nacl.box(plaintext, nonce, hostKeys.publicKey, relayKeys.secretKey)
    ).toString('base64'),
    expiresAt
  }
}

function helloAck(
  generation: number,
  conns: { activeConnIds?: string[]; pendingConns?: Record<string, unknown>[] } = {}
): Record<string, unknown> {
  return {
    type: 'host-hello-ack',
    v: 1,
    generation,
    controlResumeSecret: RESUME_SECRET,
    leaseExpiresAt: NOW + 60_000,
    activeConnIds: conns.activeConnIds ?? [],
    pendingConns: conns.pendingConns ?? []
  }
}

function connOpen(connId: string): Record<string, unknown> {
  return {
    type: 'conn-open',
    connId,
    connTicket: 'B'.repeat(43),
    kind: 'resume',
    relayDeviceId: 'device-1',
    attachDeadlineMs: 10_000
  }
}

type DataDial = { url: string; generation: string | undefined }

function setup(alternateCellUrls?: string[]) {
  const controls: FakeControlSocket[] = []
  const dataDials: DataDial[] = []
  const assignment: RelayAssignment = {
    v: 1,
    cellUrl: PRIMARY,
    assignmentEpoch: 3,
    lease: 'lease',
    ...(alternateCellUrls ? { alternateCellUrls } : {})
  }
  const origin = new RelayControlOrigin({
    assignment,
    relayJwt: 'relay-jwt',
    relayHostId: RELAY_HOST_ID,
    identity: { userId: 'user-1', profileId: 'profile-1', organizationId: 'org-1' },
    keypair: {
      publicKey: hostKeys.publicKey,
      secretKey: hostKeys.secretKey,
      publicKeyB64: Buffer.from(hostKeys.publicKey).toString('base64')
    },
    appVersion: '1.2.3',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the origin only calls attachTransport and prepareEarlyRelayE2EE, both stubbed here; data dials never get far enough to use the wiring.
    mobileSocketWiring: {
      attachTransport: () => () => {},
      prepareEarlyRelayE2EE: () => null
    } as unknown as MobileSocketWiring,
    createControlSocket: (url) => {
      const socket = new FakeControlSocket(url)
      controls.push(socket)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RelayControlClient uses only the EventEmitter events, send, ping, close, terminate and readyState/OPEN that FakeControlSocket implements.
      return socket as unknown as WebSocket
    },
    createDataSocket: (url, headers) => {
      dataDials.push({ url, generation: headers?.[RELAY_HOST_DATA_GENERATION_HEADER] })
      throw new Error('test: data dials are only recorded')
    },
    onConnectionOwned: vi.fn(),
    onConnectionReleased: vi.fn(),
    onDrain: vi.fn(),
    onDataPathUnhealthy: vi.fn(),
    onClose: vi.fn(),
    random: () => 0
  })
  return { origin, controls, dataDials }
}

async function nextControl(
  controls: FakeControlSocket[],
  count: number
): Promise<FakeControlSocket> {
  await vi.waitFor(() => expect(controls.length).toBeGreaterThanOrEqual(count))
  return controls[count - 1]!
}

describe('RelayControlOrigin conn-open in the same read as host-hello-ack', () => {
  const origins: RelayControlOrigin[] = []

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    await Promise.all(origins.splice(0).map((origin) => origin.close()))
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('dials a first connect with the acknowledged generation, not 0', async () => {
    const { origin, controls, dataDials } = setup()
    origins.push(origin)
    const opening = origin.open()
    const control = await nextControl(controls, 1)
    control.open()
    control.deliver(helloAck(5), connOpen('conn-1'))
    await opening

    expect(dataDials).toEqual([
      { url: `wss://primary.example.test/v1/host/data/conn-1`, generation: '5' }
    ])
  })

  it('dials through the alternate a control race was won on', async () => {
    const { origin, controls, dataDials } = setup([ALTERNATE])
    origins.push(origin)
    const opening = origin.open()
    const primary = await nextControl(controls, 1)
    // The primary path fails, so the race dials the alternate at once.
    primary.terminate()
    const alternate = await nextControl(controls, 2)
    expect(alternate.url).toBe('wss://alternate.example.test/v1/host/control')
    alternate.open()
    alternate.deliver(challenge(ALTERNATE))
    await vi.waitFor(() =>
      expect(alternate.sent.some((frame) => frame.includes('"type":"host-challenge-ack"'))).toBe(
        true
      )
    )
    alternate.deliver(helloAck(5), connOpen('conn-1'))
    await opening

    expect(dataDials).toEqual([
      { url: `wss://alternate.example.test/v1/host/data/conn-1`, generation: '5' }
    ])
  })

  it('dials a rebind’s conn-open with the generation its own hello-ack names', async () => {
    const { origin, controls, dataDials } = setup()
    origins.push(origin)
    const opening = origin.open()
    const first = await nextControl(controls, 1)
    first.open()
    first.deliver(helloAck(5))
    await opening

    const rebinding = origin.rebind('relay-jwt-2', {
      v: 1,
      cellUrl: PRIMARY,
      assignmentEpoch: 4,
      lease: 'lease-2'
    })
    const second = await nextControl(controls, 2)
    second.open()
    second.deliver(helloAck(6), connOpen('conn-2'))
    await rebinding

    expect(dataDials).toEqual([
      { url: `wss://primary.example.test/v1/host/data/conn-2`, generation: '6' }
    ])
  })

  it('dials a held conn-open once when the ack also lists it, and never one the ack says is active', async () => {
    const { origin, controls, dataDials } = setup()
    origins.push(origin)
    const opening = origin.open()
    const control = await nextControl(controls, 1)
    control.open()
    const pending = {
      connId: 'conn-1',
      connTicket: 'B'.repeat(43),
      kind: 'resume',
      relayDeviceId: 'device-1'
    }
    control.deliver(
      helloAck(5, { activeConnIds: ['conn-2'], pendingConns: [pending] }),
      connOpen('conn-1'),
      connOpen('conn-2')
    )
    await opening

    expect(dataDials).toEqual([
      { url: `wss://primary.example.test/v1/host/data/conn-1`, generation: '5' }
    ])
  })

  it('dials through the alternate a failover promoted', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    vi.setSystemTime(NOW)
    const { origin, controls, dataDials } = setup([ALTERNATE])
    origins.push(origin)
    const opening = origin.open()
    const primary = await nextControl(controls, 1)
    primary.open()
    primary.deliver(challenge(PRIMARY))
    await vi.waitFor(() => expect(primary.sent.join()).toContain('host-challenge-ack'))
    primary.deliver(helloAck(5))
    await opening

    // Unanswered pings stall the primary path; the failover resumes on the alternate.
    await vi.advanceTimersByTimeAsync(40_000)
    const alternate = await nextControl(controls, 2)
    expect(alternate.url).toBe('wss://alternate.example.test/v1/host/control')
    alternate.open()
    alternate.deliver(challenge(ALTERNATE, 5))
    await vi.waitFor(() => expect(alternate.sent.join()).toContain('host-challenge-ack'))
    alternate.deliver(helloAck(5), connOpen('conn-1'))
    await vi.waitFor(() => expect(dataDials).toHaveLength(1))

    expect(dataDials).toEqual([
      { url: 'wss://alternate.example.test/v1/host/data/conn-1', generation: '5' }
    ])
  })

  it('drops a control that closes before activation, and the next ack replays its attach', async () => {
    const { origin, controls, dataDials } = setup()
    origins.push(origin)
    const first = origin.open()
    const closing = await nextControl(controls, 1)
    closing.open()
    // hello-ack, conn-open and the close share one read: the control never activates.
    closing.deliver(helloAck(5), connOpen('conn-1'))
    closing.terminate()
    await expect(first).rejects.toThrow('relay_control_closed_before_activation')
    expect(dataDials).toEqual([])

    const second = origin.open()
    const next = await nextControl(controls, 2)
    next.open()
    const pending = { connId: 'conn-1', connTicket: 'B'.repeat(43) }
    next.deliver(helloAck(6, { pendingConns: [pending] }))
    await second

    // The relay states no kind/device; the conn-open observed earlier supplies them.
    expect(dataDials).toEqual([
      { url: 'wss://primary.example.test/v1/host/data/conn-1', generation: '6' }
    ])
  })
})

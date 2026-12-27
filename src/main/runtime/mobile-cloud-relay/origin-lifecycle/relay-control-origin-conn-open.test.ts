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

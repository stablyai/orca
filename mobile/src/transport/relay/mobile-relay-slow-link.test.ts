// A real phone relay session and a real desktop channel joined by a link with a set rate and delay,
// on fake timers. Like a relay, the link hides its backlog: the desktop's bufferedAmount stays 0.
import { randomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import type { WebSocket as NodeWebSocket } from 'ws'
import { E2EEChannel } from '@orca/test-host/main/runtime/rpc/mobile/e2ee/e2ee-channel'
import { connectMobileRelayRpcSession } from '@orca/test-mobile/transport/relay/mobile-relay-rpc-session'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const RELAY_HOST_ID = 'AbCdEf0123_-xyZ9'
const PACKET_BYTES = 1400
// Text on the wire is base64 of incompressible bytes, so compression can't change what a reply weighs.
const BUNDLE_WINDOW_BYTES = 48 * 1024

type SimulatedLinkOptions = {
  bytesPerSecond: number
  roundTripMs: number
  /** Share of packets lost, each resent after a round trip and later ones after twice as long. */
  loss?: number
  seed?: number
  /** Drops what the phone declares, as an older phone would. */
  hideCapability?: string
}

type Direction = (bytes: number, deliver: () => void) => void

function openSimulatedRelaySession(options: SimulatedLinkOptions) {
  const keys = nacl.box.keyPair()
  let cut = false
  let state = options.seed ?? 1
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  const direction = (): Direction => {
    let freeAt = 0
    let deliveredAt = 0
    // TCP's own slow start: 10 packets, then one more for each that is acknowledged.
    let mayHold = 10 * PACKET_BYTES
    let held = 0
    const acknowledgedAt: { bytes: number; at: number }[] = []
    return (bytes, deliver) => {
      freeAt = Math.max(freeAt, Date.now())
      for (let left = bytes; left > 0; left -= PACKET_BYTES) {
        const packet = Math.min(left, PACKET_BYTES)
        while (acknowledgedAt[0] && (acknowledgedAt[0].at <= freeAt || held + packet > mayHold)) {
          const acknowledged = acknowledgedAt.shift()!
          freeAt = Math.max(freeAt, acknowledged.at)
          held -= acknowledged.bytes
          mayHold += acknowledged.bytes
        }
        freeAt += (packet / options.bytesPerSecond) * 1000
        let arrivesAt = freeAt + options.roundTripMs / 2
        for (let waitMs = options.roundTripMs; random() < (options.loss ?? 0); waitMs *= 2) {
          arrivesAt += waitMs
        }
        // In order, like TCP: a lost packet holds back everything after it.
        deliveredAt = Math.max(deliveredAt, arrivesAt)
        held += packet
        acknowledgedAt.push({ bytes: packet, at: deliveredAt + options.roundTripMs / 2 })
      }
      setTimeout(() => {
        if (!cut) {
          deliver()
        }
      }, deliveredAt - Date.now())
    }
  }
  const down = direction()
  const up = direction()
  const wire = { downFrames: 0, downBytes: 0, upFrames: 0, upBytes: 0 }

  const phone = {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    onopen: () => {},
    onmessage: (_event: { data: unknown }) => {},
    onerror: () => {},
    onclose: (_event: { code: number; reason: string }) => {},
    send(data: string | Uint8Array) {
      wire.upFrames += 1
      wire.upBytes += data.length
      up(data.length, () => receiveOnDesktop(data))
    },
    close() {
      phone.readyState = 3
    }
  }
  const sendToPhone = (data: string | Uint8Array): void => {
    wire.downFrames += 1
    wire.downBytes += data.length
    down(data.length, () => {
      if (phone.readyState === 1) {
        phone.onmessage({
          data:
            typeof data === 'string'
              ? data
              : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        })
      }
    })
  }
  const desktopSocket = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: sendToPhone }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the channel only reads these fields and sends.
  const channel = new E2EEChannel(desktopSocket as unknown as NodeWebSocket, {
    serverSecretKey: keys.secretKey,
    resolveAuthenticatedDevice: (token) => ({
      deviceId: 'device-1',
      deviceToken: token,
      scope: 'mobile',
      clientId: token,
      callerFingerprint: 'test-fingerprint',
      credentialRevision: 0
    }),
    onReady: () => {},
    onError: (code, reason) => {
      throw new Error(`desktop closed the session: ${code} ${reason}`)
    },
    transportContext: { transport: 'relay', relayHostId: RELAY_HOST_ID },
    requireV2: true
  })
  channel.onMessage((plaintext, reply) => {
    const request: {
      id: string
      method: string
      params?: { clientCapabilities?: string[]; bytes?: number }
    } = JSON.parse(plaintext)
    if (request.method === 'runtime.clientCapabilities.update') {
      channel.capabilitySource.replace(
        request.params?.clientCapabilities?.filter((entry) => entry !== options.hideCapability)
      )
    }
    const result =
      request.method === 'pairing.getEndpoints'
        ? {
            v: 1,
            relay: relayEndpoint,
            resumeConfirmation: {
              v: 1,
              reqId: 'resume-request-1',
              currentVersion: 1,
              acceptedAs: 'current',
              renewed: true,
              resumeExpiresAt: 4_000_000_000_000
            }
          }
        : { data: randomBytes(request.params?.bytes ?? 0).toString('base64') }
    reply(JSON.stringify({ id: request.id, ok: true, result }))
  })
  const receiveOnDesktop = (data: string | Uint8Array): void => {
    if (typeof data === 'string' && data.includes('"relay-auth"')) {
      sendToPhone(
        JSON.stringify({
          type: 'relay-hello',
          ok: true,
          credentialKind: 'resume',
          leaseExpiresAt: 4_000_000_000_000,
          acceptedCredentialVersion: 1,
          acceptedAs: 'current',
          resumeExpiresAt: 4_000_000_000_000
        })
      )
      return
    }
    channel.handleRawMessage(data)
  }
  const relayEndpoint = {
    v: 1 as const,
    directorUrl: 'https://director.example.com',
    cellUrl: 'https://cell.example.com',
    assignmentEpoch: 1,
    relayHostId: RELAY_HOST_ID,
    e2eeFraming: 2 as const
  }
  const session = connectMobileRelayRpcSession({
    relay: relayEndpoint,
    resumeToken: 'resume-token',
    resumeCredentialVersion: 1,
    resumeConfirmReqId: 'resume-request-1',
    deviceToken: 'device-token',
    desktopPublicKeyB64: Buffer.from(keys.publicKey).toString('base64'),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session only uses these fields, handlers and methods.
    createSocket: () => phone as unknown as WebSocket
  })
  setTimeout(() => phone.onopen(), options.roundTripMs)
  return {
    session,
    wire,
    /** The link goes silent both ways without closing, as a dead radio path does. */
    cut: () => {
      cut = true
    },
    close: () => {
      session.close()
      channel.destroy()
    }
  }
}

const BUNDLE_WINDOW = 'mobileWeb.bundle.brotliRange'
const NO_TIMEOUT = { timeoutMs: 900_000 }

type Link = ReturnType<typeof openSimulatedRelaySession>
const open: Link[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  open.splice(0).forEach((link) => link.close())
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function connect(options: SimulatedLinkOptions): Promise<Link> {
  const link = openSimulatedRelaySession(options)
  open.push(link)
  await vi.waitFor(() => expect(link.session.getResumeConfirmation()).not.toBeNull(), {
    timeout: 20_000
  })
  return link
}

/** Four readers at a time, as a bundle download runs; resolves with how long it all took. */
async function readWindows(link: Link, count: number): Promise<number> {
  const startedAt = Date.now()
  let left = count
  const reader = async (): Promise<void> => {
    while (left-- > 0) {
      await link.session.sendRequest(BUNDLE_WINDOW, { bytes: BUNDLE_WINDOW_BYTES }, NO_TIMEOUT)
    }
  }
  await Promise.all([reader(), reader(), reader(), reader()])
  return Date.now() - startedAt
}

async function waitFor(link: Link, method: string): Promise<number> {
  const askedAt = Date.now()
  await link.session.sendRequest(method, {}, NO_TIMEOUT)
  return Date.now() - askedAt
}

it('keeps a 2.4 KB/s download connected through resume and network checks', async () => {
  const link = await connect({ bytesPerSecond: 2_400, roundTripMs: 600, loss: 0.05 })
  const download = readWindows(link, 4)
  for (let check = 0; check < 10; check++) {
    await vi.advanceTimersByTimeAsync(5_000)
    link.session.notifyForeground?.(check % 2 === 0 ? 'app-resume' : 'network-change')
  }
  expect(link.session.getState()).toBe('connected')
  await vi.advanceTimersByTimeAsync(120_000)
  await expect(download).resolves.toBeGreaterThan(80_000)
})

it('ends a session whose link died mid-download within two silent resume checks', async () => {
  const link = await connect({ bytesPerSecond: 5_000, roundTripMs: 500 })
  readWindows(link, 40).catch(() => {})
  await vi.advanceTimersByTimeAsync(20_000)
  link.cut()
  link.session.notifyForeground?.('app-resume')
  await vi.advanceTimersByTimeAsync(8_000)
  expect(link.session.getState()).toBe('disconnected')
})

it('answers probes and ordinary replies within 2 s while a download fills a 5 KB/s link', async () => {
  const link = await connect({ bytesPerSecond: 5_000, roundTripMs: 500 })
  readWindows(link, 40).catch(() => {})
  const waits: Promise<number>[] = []
  for (let round = 0; round < 10; round++) {
    await vi.advanceTimersByTimeAsync(4_000)
    waits.push(waitFor(link, 'status.get'), waitFor(link, 'terminal.list'))
  }
  await vi.advanceTimersByTimeAsync(5_000)
  expect(Math.max(...(await Promise.all(waits)))).toBeLessThan(2_000)
})

it('downloads as fast as an unpaced host on a 10 MB/s link with a 300 ms round trip', async () => {
  const download = async (link: Link): Promise<number> => {
    const elapsed = readWindows(link, 80)
    await vi.advanceTimersByTimeAsync(30_000)
    return elapsed
  }
  const paced = await download(await connect({ bytesPerSecond: 10_000_000, roundTripMs: 300 }))
  vi.stubEnv('ORCA_DISABLE_MOBILE_PACED_FRAMES', '1')
  const unpaced = await download(await connect({ bytesPerSecond: 10_000_000, roundTripMs: 300 }))
  expect(paced).toBeLessThanOrEqual(unpaced * 1.05)
})

it.each([
  ['a phone that declares no paced frames', { hideCapability: 'transport.paced-frames.v1' }, ''],
  ['a host that sends none', {}, '1'],
  ['both sides pacing', {}, '']
])('delivers interleaved large replies whole with %s', async (_name, options, disabled) => {
  vi.stubEnv('ORCA_DISABLE_MOBILE_PACED_FRAMES', disabled)
  const link = await connect({ bytesPerSecond: 200_000, roundTripMs: 300, ...options })
  const replies = Promise.all(
    [BUNDLE_WINDOW, 'worktree.ps', 'status.get'].map((method) =>
      link.session.sendRequest(method, { bytes: 90_000 }, NO_TIMEOUT)
    )
  )
  await vi.advanceTimersByTimeAsync(20_000)
  for (const reply of await replies) {
    expect(reply).toMatchObject({
      ok: true,
      result: { data: expect.stringMatching(/^.{120000}$/) }
    })
  }
})

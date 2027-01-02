// A real phone relay session and a real desktop channel joined by a link with a set rate and delay,
// on fake timers. Like a relay, the link hides its backlog: the desktop's bufferedAmount stays 0.
import { randomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import type { WebSocket as NodeWebSocket } from 'ws'
import { encodeMobileWebBundlePackFrame } from '@orca/test-host/shared/mobile-web-bundle/pack-stream-protocol'
import type { RpcBinarySendOptions } from '@orca/test-host/main/runtime/rpc/transports/rpc-binary-sender'
import { E2EEChannel } from '@orca/test-host/main/runtime/rpc/mobile/e2ee/e2ee-channel'
import { connectMobileRelayRpcSession } from '@orca/test-mobile/transport/relay/mobile-relay-rpc-session'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Simulated minutes take real seconds of encryption, more on a loaded machine.
vi.setConfig({ testTimeout: 60_000 })

const RELAY_HOST_ID = 'AbCdEf0123_-xyZ9'
const PACKET_BYTES = 1400
// Text on the wire is base64 of incompressible bytes, so compression can't change what a reply weighs.
const BUNDLE_WINDOW_BYTES = 48 * 1024
const PACK_FRAME_BYTES = 128 * 1024

/** Rates and delay may be changed while a session runs. */
type SimulatedLinkOptions = {
  bytesPerSecond: number
  /** The phone's uplink, when it differs. */
  upBytesPerSecond?: number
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
  const direction = (bytesPerSecond: () => number): Direction => {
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
        freeAt += (packet / bytesPerSecond()) * 1000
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
  const down = direction(() => options.bytesPerSecond)
  const up = direction(() => options.upBytesPerSecond ?? options.bytesPerSecond)
  const wire = { downFrames: 0, downBytes: 0, deliveredDownBytes: 0, upFrames: 0, upBytes: 0 }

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
      wire.deliveredDownBytes += data.length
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
  const desktopClosed: string[] = []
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
      desktopClosed.push(`${code} ${reason}`)
      desktopSocket.readyState = 3
    },
    transportContext: { transport: 'relay', relayHostId: RELAY_HOST_ID },
    requireV2: true
  })
  const host: {
    push: (text: string) => void
    pushBinary: (bytes: Uint8Array<ArrayBufferLike>, options?: RpcBinarySendOptions) => unknown
  } = { push: () => {}, pushBinary: () => {} }
  channel.onMessage((plaintext, reply, sendBinary) => {
    const request: {
      id: string
      method: string
      params?: { clientCapabilities?: string[]; bytes?: number }
    } = JSON.parse(plaintext)
    if (request.method === 'terminal.subscribe') {
      host.push = reply
      host.pushBinary = sendBinary
    }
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
    host,
    desktopClosed,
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
  // Off unless the host's rollout flag or this says otherwise.
  vi.stubEnv('ORCA_DISABLE_MOBILE_PACED_FRAMES', '0')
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
  // Not vi.waitFor, which moves simulated time only as fast as real time.
  for (let step = 0; step < 200 && !link.session.getResumeConfirmation(); step++) {
    await vi.advanceTimersByTimeAsync(100)
  }
  expect(link.session.getResumeConfirmation()).not.toBeNull()
  return link
}

/** Four readers at a time, as a bundle download runs; resolves with how long it all took. */
async function readWindows(
  link: Link,
  count: number,
  bytes = BUNDLE_WINDOW_BYTES
): Promise<number> {
  const startedAt = Date.now()
  let left = count
  const reader = async (): Promise<void> => {
    while (left-- > 0) {
      await link.session.sendRequest(BUNDLE_WINDOW, { bytes }, NO_TIMEOUT)
    }
  }
  await Promise.all([reader(), reader(), reader(), reader()])
  return Date.now() - startedAt
}

/** Lets the host push on the lane that terminal output and screen frames use. */
async function subscribe(link: Link): Promise<void> {
  const subscribed = link.session.sendRequest('terminal.subscribe', {}, NO_TIMEOUT)
  await vi.advanceTimersByTimeAsync(3_000)
  await subscribed
}

/** A bundle as the host streams it: a frame more whenever the last has left its queue. */
async function streamPack(link: Link, frames: number): Promise<number[]> {
  await subscribe(link)
  const received: number[] = []
  const stop = link.session.subscribe('mobileWeb.bundle.packStream', { streamId: 1 }, () => {}, {
    onPackStreamFrame: (frame) => received.push(frame.seq)
  })
  let seq = 0
  const pump = setInterval(() => {
    while (seq < frames) {
      const payload = randomBytes(PACK_FRAME_BYTES)
      const frame = encodeMobileWebBundlePackFrame({ streamId: 1, seq, payload })
      const options = { dropWhenBacklogged: true, method: 'mobileWeb.bundle.packStream' }
      if (link.host.pushBinary(frame, options) !== true) {
        return
      }
      seq += 1
    }
    clearInterval(pump)
  }, 10)
  open.push({ ...link, close: () => (clearInterval(pump), stop()) })
  return received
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

it('reports bundle parts apart from other replies, which can come from a host that sends no bundle', async () => {
  const link = await connect({ bytesPerSecond: 20_000, roundTripMs: 200 })
  const listed = link.session.sendRequest('worktree.ps', { bytes: 90_000 }, NO_TIMEOUT)
  await vi.advanceTimersByTimeAsync(20_000)
  await listed
  expect(link.session.getLastBulkPartAt?.()).toBeNull()
  readWindows(link, 4).catch(() => {})
  await vi.advanceTimersByTimeAsync(4_000)
  expect(link.session.getLastBulkPartAt?.()).toBeGreaterThan(Date.now() - 2_000)
})

it('streams a bundle over a 20 KB/s link without holding up replies or screen frames', async () => {
  const link = await connect({ bytesPerSecond: 20_000, roundTripMs: 500 })
  const received = await streamPack(link, 10)
  const waits: Promise<number>[] = []
  let screens = 0
  for (let round = 0; round < 20; round++) {
    await vi.advanceTimersByTimeAsync(2_000)
    waits.push(waitFor(link, 'status.get'), waitFor(link, 'terminal.list'))
    const screen = new Uint8Array(4_000).fill(0x62)
    screens += link.host.pushBinary(screen, { dropWhenBacklogged: true }) === true ? 1 : 0
  }
  await vi.advanceTimersByTimeAsync(60_000)
  expect(Math.max(...(await Promise.all(waits)))).toBeLessThan(2_000)
  expect(screens).toBeGreaterThan(15)
  expect(received).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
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
  ['a phone that declares no paced frames', { hideCapability: 'transport.paced-frames.v1' }, '0'],
  ['a host that sends none', {}, '1'],
  ['a host nobody turned it on for', {}, ''],
  ['both sides pacing', {}, '0']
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

it('fills a link again after its round trip rises from 60 to 800 ms', async () => {
  const options = { bytesPerSecond: 200_000, roundTripMs: 60 }
  const link = await connect(options)
  readWindows(link, 1_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(20_000)
  options.roundTripMs = 800
  await vi.advanceTimersByTimeAsync(40_000)
  const sentBefore = link.wire.downBytes
  await vi.advanceTimersByTimeAsync(20_000)
  expect(link.wire.downBytes - sentBefore).toBeGreaterThan(0.9 * 20 * 200_000)
})

it('fills a longer path after short bursts that never could', async () => {
  const options = { bytesPerSecond: 200_000, roundTripMs: 100 }
  const link = await connect(options)
  readWindows(link, 60).catch(() => {})
  await vi.advanceTimersByTimeAsync(40_000)
  options.roundTripMs = 2_000
  for (let burst = 0; burst < 6; burst++) {
    readWindows(link, 7).catch(() => {})
    await vi.advanceTimersByTimeAsync(34_000)
  }
  readWindows(link, 1_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(40_000)
  const sentBefore = link.wire.downBytes
  await vi.advanceTimersByTimeAsync(20_000)
  // The simulated link itself carries about 88 KB/s at this delay.
  expect(link.wire.downBytes - sentBefore).toBeGreaterThan(20 * 70_000)
})

it('still answers promptly after ten minutes of ordinary replies filling the link', async () => {
  const link = await connect({ bytesPerSecond: 100_000, roundTripMs: 300, loss: 0.0005, seed: 9 })
  const keepAsking = async (): Promise<void> => {
    for (;;) {
      await link.session.sendRequest('worktree.ps', { bytes: 45_000 }, NO_TIMEOUT)
    }
  }
  // Enough waiting to keep the link full, too little to outgrow pacing.
  for (let reader = 0; reader < 16; reader++) {
    keepAsking().catch(() => {})
  }
  await vi.advanceTimersByTimeAsync(600_000)
  const waited = waitFor(link, 'status.get')
  await vi.advanceTimersByTimeAsync(60_000)
  await expect(waited).resolves.toBeLessThan(3_000)
})

it('still answers within 6 s after ten minutes of downloading at 1.2 KB/s', async () => {
  const link = await connect({ bytesPerSecond: 1_200, roundTripMs: 800 })
  readWindows(link, 100).catch(() => {})
  await vi.advanceTimersByTimeAsync(600_000)
  const waited = waitFor(link, 'terminal.list')
  await vi.advanceTimersByTimeAsync(200_000)
  await expect(waited).resolves.toBeLessThan(6_000)
})

it('answers promptly again once the backlog from a sudden slowdown has drained', async () => {
  const options = { bytesPerSecond: 2_000_000, roundTripMs: 300 }
  const link = await connect(options)
  readWindows(link, 1_000, 1_000_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(20_000)
  options.bytesPerSecond = 20_000
  // The host takes a few seconds to notice, and how much it sends meanwhile varies.
  await vi.advanceTimersByTimeAsync(10_000)
  const backlogBytes = link.wire.downBytes - link.wire.deliveredDownBytes
  await vi.advanceTimersByTimeAsync((backlogBytes / 20_000) * 1000 + 20_000)
  const waited = waitFor(link, 'terminal.list')
  await vi.advanceTimersByTimeAsync(200_000)
  await expect(waited).resolves.toBeLessThan(3_000)
})

it('finishes a phone upload that holds its receipts back for over a minute', async () => {
  const link = await connect({ bytesPerSecond: 200_000, upBytesPerSecond: 5_000, roundTripMs: 200 })
  const primed = link.session.sendRequest('worktree.ps', { bytes: 90_000 }, NO_TIMEOUT)
  await vi.advanceTimersByTimeAsync(20_000)
  await primed
  await subscribe(link)
  const event = JSON.stringify({ id: 'event', ok: true, result: { text: 'y'.repeat(900) } })
  const output = setInterval(() => link.host.push(event), 200)
  const upload = link.session.sendRequest('files.write', { text: 'x'.repeat(341_000) }, NO_TIMEOUT)
  const settled = Promise.allSettled([upload])
  await vi.advanceTimersByTimeAsync(120_000)
  clearInterval(output)
  expect(link.session.getState()).toBe('connected')
  expect(await settled).toMatchObject([{ status: 'fulfilled', value: { ok: true } }])
})

it('lets a phone wait 34 s on its own upload while the host has nothing to say', async () => {
  const link = await connect({
    bytesPerSecond: 200_000,
    upBytesPerSecond: 20_000,
    roundTripMs: 200
  })
  const primed = link.session.sendRequest('worktree.ps', { bytes: 90_000 }, NO_TIMEOUT)
  await vi.advanceTimersByTimeAsync(20_000)
  await primed
  const upload = link.session.sendRequest('files.write', { text: 'x'.repeat(512_000) }, NO_TIMEOUT)
  const settled = Promise.allSettled([upload])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await settled).toMatchObject([{ status: 'fulfilled', value: { ok: true } }])
})

it('keeps a host serving a phone that went silent for as many frames as an unpaced one', async () => {
  const link = await connect({ bytesPerSecond: 200_000, roundTripMs: 200 })
  await subscribe(link)
  link.cut()
  for (let frame = 0; frame < 6_000; frame++) {
    link.host.push(JSON.stringify({ id: 'event', ok: true, result: { text: 'y'.repeat(200) } }))
    await vi.advanceTimersByTimeAsync(10)
  }
  expect(link.desktopClosed).toEqual([])
})

it('keeps screen frames coming while a bundle fills a slow link', async () => {
  const link = await connect({ bytesPerSecond: 100_000, roundTripMs: 200 })
  await subscribe(link)
  readWindows(link, 1_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(5_000)
  let sent = 0
  for (let frame = 0; frame < 200; frame++) {
    // A real frame starts with its kind; a random first byte can read as a paced part.
    const screen = randomBytes(20_000)
    screen[0] = 0x62
    const accepted = link.host.pushBinary(screen, { dropWhenBacklogged: true })
    sent += accepted === true ? 1 : 0
    await vi.advanceTimersByTimeAsync(100)
  }
  // The link has room for about half of these, and the download keeps a share.
  expect(sent).toBeGreaterThan(40)
})

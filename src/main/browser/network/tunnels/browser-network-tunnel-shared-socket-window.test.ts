// A tunnel sharing its socket with terminals holds what its host may have in flight per stream to
// the shared-socket window, against a host that still grants and accepts the full v2 window.
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  BrowserNetworkTunnelOpcode,
  decodeBrowserNetworkTunnelFrame
} from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import { BROWSER_NETWORK_TUNNEL_WINDOW_V2_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { PairedRuntimeBrowserNetworkTransport } from '../execution-routes/paired-runtime-browser-network-transport'
import { BrowserNetworkTunnelClient } from './browser-network-tunnel-client'
import type { BrowserNetworkTunnelDuplex } from './browser-network-tunnel-duplex'
import { BrowserNetworkTunnelOutboundMemoryBudgetRegistry } from './browser-network-tunnel-outbound-memory-budget'
import { BrowserNetworkTunnelSession } from './browser-network-tunnel-session'
import {
  BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_CONNECTION_WINDOW_BYTES,
  BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_FLOW_CONTROL,
  BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_STREAM_WINDOW_BYTES,
  BROWSER_NETWORK_TUNNEL_WINDOW_V2_FLOW_CONTROL,
  type BrowserNetworkTunnelFlowControl,
  type BrowserNetworkTunnelSocket
} from './browser-network-tunnel-stream-state'

const CHUNK = 64 * 1024
const TOTAL = 16 * 1024 * 1024

class BulkDestination extends EventEmitter implements BrowserNetworkTunnelSocket {
  destroyed = false
  paused = false
  sent = 0
  written = 0
  constructor(private readonly total: number) {
    super()
  }
  setNoDelay(): this {
    return this
  }
  pause(): this {
    this.paused = true
    return this
  }
  resume(): this {
    this.paused = false
    return this
  }
  write(bytes: Uint8Array, callback?: () => void): boolean {
    this.written += bytes.byteLength
    if (callback) {
      queueMicrotask(callback)
    }
    return true
  }
  end(): this {
    return this
  }
  destroy(): this {
    this.destroyed = true
    return this
  }
  /** A bulk download: sends until the tunnel pauses it. */
  feed(): void {
    while (!this.paused && this.sent < this.total) {
      this.sent += CHUNK
      this.emit('data', new Uint8Array(CHUNK))
    }
  }
}

const dataBytes = (frames: Uint8Array<ArrayBufferLike>[]): number =>
  frames.reduce((sum, bytes) => {
    const frame = decodeBrowserNetworkTunnelFrame(bytes)
    return frame?.opcode === BrowserNetworkTunnelOpcode.Data ? sum + frame.payload.byteLength : sum
  }, 0)

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

type TunnelEnds = {
  /** Frames the host sent, waiting on the slow link until delivered. */
  link: Uint8Array<ArrayBufferLike>[]
  /** Hands the client what the host sent. */
  toClient: (bytes: Uint8Array<ArrayBufferLike>) => void
  open: () => Promise<BrowserNetworkTunnelDuplex>
  closures: Error[]
  close: () => void
}

/** A host in the field: the full v2 window, whatever the client grants. */
type Download = {
  /** Concurrent bulk streams, each sending `perStream` bytes. */
  streams: number
  perStream: number
  /** Bytes received before in flight is measured: the host's first connection window is granted
   *  by the protocol, so a client can only hold it back once that much has arrived. */
  warmup: number
}
const ONE_STREAM: Download = { streams: 1, perStream: TOTAL, warmup: 0 }

function hostSession(
  link: Uint8Array<ArrayBufferLike>[],
  perStream: number
): { session: BrowserNetworkTunnelSession; destinations: BulkDestination[] } {
  const destinations: BulkDestination[] = []
  const session = new BrowserNetworkTunnelSession({
    tunnelGeneration: 1,
    connect: () => {
      const destination = new BulkDestination(perStream)
      destinations.push(destination)
      return destination
    },
    sendBinary: (bytes) => link.push(bytes) > 0,
    flowControl: BROWSER_NETWORK_TUNNEL_WINDOW_V2_FLOW_CONTROL
  })
  return { session, destinations }
}

/** Downloads over a slow link and returns the most data the host had in flight after warmup. */
async function peakInFlight(
  ends: TunnelEnds,
  destinations: BulkDestination[],
  download: Download
): Promise<number> {
  const deliver = (): void => {
    for (const frame of ends.link.splice(0)) {
      ends.toClient(frame)
    }
  }
  let received = 0
  for (let index = 0; index < download.streams; index += 1) {
    const opening = ends.open()
    await settle()
    destinations[index]!.emit('connect')
    deliver()
    const duplex = await opening
    duplex.on('data', (chunk: Buffer) => {
      received += chunk.byteLength
      queueMicrotask(() => duplex.settleRead(chunk.byteLength))
    })
  }
  const total = download.streams * download.perStream
  let peak = 0
  for (let round = 0; received < total && round < 20_000; round += 1) {
    destinations.forEach((destination) => destination.feed())
    const inFlight = dataBytes(ends.link)
    if (received >= download.warmup) {
      peak = Math.max(peak, inFlight)
    }
    deliver()
    await settle()
  }
  expect(ends.closures).toEqual([])
  expect(received).toBe(total)
  ends.close()
  return peak
}

function directClient(
  flowControl: BrowserNetworkTunnelFlowControl,
  download: Download = ONE_STREAM
): Promise<number> {
  const link: Uint8Array<ArrayBufferLike>[] = []
  const host = hostSession(link, download.perStream)
  const lease = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry().acquire('test')!
  const closures: Error[] = []
  const client = new BrowserNetworkTunnelClient({
    tunnelGeneration: 1,
    sendBinary: (bytes) => (host.session.handleBinary(bytes), true),
    outboundMemory: lease,
    flowControl,
    onClosed: (error) => closures.push(error)
  })
  const ends: TunnelEnds = {
    link,
    toClient: (bytes) => client.handleBinary(bytes),
    open: () => client.open({ host: 'localhost', port: 3000 }),
    closures,
    close: () => {
      client.close(new Error('done'))
      host.session.close()
      lease.release()
    }
  }
  return peakInFlight(ends, host.destinations, download)
}

/** The forward transport over a fake attach whose host is a real session, as a relayed port
 *  forward rides its machine's relay socket (`sharedSocket`) or its own socket. */
function transportClient(sharedSocket: boolean): Promise<number> {
  const link: Uint8Array<ArrayBufferLike>[] = []
  const host = hostSession(link, TOTAL)
  const lease = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry().acquire('test')!
  let onBinary = (_bytes: Uint8Array<ArrayBufferLike>): void => {}
  const transport = new PairedRuntimeBrowserNetworkTransport({
    connection: {
      endpoint: 'ws://127.0.0.1:9',
      hostPublicKeyB64: 'key',
      credential: { kind: 'token', deviceToken: 'token' }
    },
    subscribe: async (_method, _params, _timeoutMs, callbacks) => {
      onBinary = (bytes) => callbacks.onBinary?.(bytes)
      setImmediate(() =>
        callbacks.onResponse({
          id: 'r',
          ok: true,
          result: {
            type: 'ready',
            tunnelGeneration: 1,
            capabilities: [BROWSER_NETWORK_TUNNEL_WINDOW_V2_CAPABILITY]
          },
          _meta: { runtimeId: 'host' }
        })
      )
      return {
        requestId: 'r',
        close: () => {},
        sendBinary: (bytes) => (host.session.handleBinary(bytes), true)
      }
    },
    ...(sharedSocket ? { connectionWindowRefusal: 'needs an update' } : {}),
    attach: { method: 'network.portForward', params: {}, clientCapabilities: [] },
    timeoutMs: 15_000,
    outboundMemory: lease,
    minimumTunnelGeneration: 0,
    onReady: () => {},
    onFailure: () => {}
  })
  const ends: TunnelEnds = {
    link,
    toClient: (bytes) => onBinary(bytes),
    open: async () => (await transport.start()).open({ host: 'localhost', port: 3000 }),
    closures: [],
    close: () => {
      transport.close()
      host.session.close()
      lease.release()
    }
  }
  return peakInFlight(ends, host.destinations, ONE_STREAM)
}

describe('a tunnel on a shared socket', () => {
  it('keeps at most its shared-socket window in flight per stream, from a host granting v2', async () => {
    const shared = await directClient(BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_FLOW_CONTROL)
    const own = await directClient(BROWSER_NETWORK_TUNNEL_WINDOW_V2_FLOW_CONTROL)

    expect(shared).toBeLessThanOrEqual(BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_STREAM_WINDOW_BYTES)
    // The window still grows to it, so a bulk stream keeps its speed up to the cap.
    expect(shared).toBe(BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_STREAM_WINDOW_BYTES)
    // A tunnel on its own socket grows to the v2 window, as before.
    expect(own).toBe(BROWSER_NETWORK_TUNNEL_WINDOW_V2_FLOW_CONTROL.streamWindowBytes)
  })

  it('is what a port forward on a relay socket gets; one on its own socket keeps v2', async () => {
    expect(await transportClient(true)).toBe(
      BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_STREAM_WINDOW_BYTES
    )
    expect(await transportClient(false)).toBe(
      BROWSER_NETWORK_TUNNEL_WINDOW_V2_FLOW_CONTROL.streamWindowBytes
    )
  })

  it('keeps at most its connection limit in flight across many busy streams, once warmed up', async () => {
    // 24 streams at the 512 KiB stream window would put 12 MiB in flight.
    const download: Download = {
      streams: 24,
      perStream: 2 * 1024 * 1024,
      warmup: BROWSER_NETWORK_TUNNEL_WINDOW_V2_FLOW_CONTROL.connectionWindow!.toClientBytes
    }
    const shared = await directClient(BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_FLOW_CONTROL, download)
    const perStreamOnly = await directClient(
      {
        ...BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_FLOW_CONTROL,
        receiveConnectionLimitBytes: undefined
      },
      download
    )

    expect(shared).toBeLessThanOrEqual(BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_CONNECTION_WINDOW_BYTES)
    expect(perStreamOnly).toBeGreaterThan(
      2 * BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_CONNECTION_WINDOW_BYTES
    )
  })

  it('uploads within the 2 MiB stream window the v2 host grants, past its own receive cap', async () => {
    const link: Uint8Array<ArrayBufferLike>[] = []
    const upLink: Uint8Array<ArrayBufferLike>[] = []
    const host = hostSession(link, 0)
    const lease = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry().acquire('test')!
    const closures: Error[] = []
    const client = new BrowserNetworkTunnelClient({
      tunnelGeneration: 1,
      sendBinary: (bytes) => upLink.push(bytes) > 0,
      outboundMemory: lease,
      flowControl: BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_FLOW_CONTROL,
      onClosed: (error) => closures.push(error)
    })
    const pump = (): void => {
      upLink.splice(0).forEach((bytes) => host.session.handleBinary(bytes))
      link.splice(0).forEach((bytes) => client.handleBinary(bytes))
    }
    const opening = client.open({ host: 'localhost', port: 3000 })
    await settle()
    pump()
    host.destinations[0]!.emit('connect')
    pump()
    const duplex = await opening
    let queued = 0
    const writeMore = (): void => {
      if (queued < TOTAL) {
        queued += CHUNK
        duplex.write(Buffer.alloc(CHUNK, 7), writeMore)
      }
    }
    writeMore()
    let peakUp = 0
    for (let round = 0; host.destinations[0]!.written < TOTAL && round < 10_000; round += 1) {
      peakUp = Math.max(peakUp, dataBytes(upLink))
      pump()
      await settle()
    }

    expect(closures).toEqual([])
    expect(host.destinations[0]!.written).toBe(TOTAL)
    // The receive cap holds back only what the host sends; uploads keep the host's v2 grants.
    expect(peakUp).toBeGreaterThan(BROWSER_NETWORK_TUNNEL_SHARED_SOCKET_STREAM_WINDOW_BYTES)
    client.close(new Error('done'))
    host.session.close()
    lease.release()
  })
})

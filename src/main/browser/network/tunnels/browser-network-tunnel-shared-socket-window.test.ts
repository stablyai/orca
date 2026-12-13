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
  write(_bytes: Uint8Array, callback?: () => void): boolean {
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
    while (!this.paused && this.sent < TOTAL) {
      this.sent += CHUNK
      this.emit('data', new Uint8Array(CHUNK))
    }
  }
}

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
function hostSession(link: Uint8Array<ArrayBufferLike>[]): {
  session: BrowserNetworkTunnelSession
  destination: () => BulkDestination
} {
  let destination: BulkDestination | null = null
  const session = new BrowserNetworkTunnelSession({
    tunnelGeneration: 1,
    connect: () => (destination = new BulkDestination()),
    sendBinary: (bytes) => link.push(bytes) > 0,
    flowControl: BROWSER_NETWORK_TUNNEL_WINDOW_V2_FLOW_CONTROL
  })
  return { session, destination: () => destination! }
}

/** Downloads TOTAL bytes over a slow link and returns the most data the host ever had in flight. */
async function peakInFlight(ends: TunnelEnds, destination: () => BulkDestination): Promise<number> {
  const deliver = (): void => {
    for (const frame of ends.link.splice(0)) {
      ends.toClient(frame)
    }
  }
  const opening = ends.open()
  await settle()
  destination().emit('connect')
  deliver()
  const duplex = await opening
  let received = 0
  duplex.on('data', (chunk: Buffer) => {
    received += chunk.byteLength
    queueMicrotask(() => duplex.settleRead(chunk.byteLength))
  })
  let peak = 0
  for (let round = 0; received < TOTAL && round < 10_000; round += 1) {
    destination().feed()
    const inFlight = ends.link.reduce((total, bytes) => {
      const frame = decodeBrowserNetworkTunnelFrame(bytes)
      return frame?.opcode === BrowserNetworkTunnelOpcode.Data
        ? total + frame.payload.byteLength
        : total
    }, 0)
    peak = Math.max(peak, inFlight)
    deliver()
    await settle()
  }
  expect(ends.closures).toEqual([])
  expect(received).toBe(TOTAL)
  ends.close()
  return peak
}

function directClient(flowControl: BrowserNetworkTunnelFlowControl): Promise<number> {
  const link: Uint8Array<ArrayBufferLike>[] = []
  const host = hostSession(link)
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
  return peakInFlight(ends, host.destination)
}

/** The forward transport over a fake attach whose host is a real session, as a relayed port
 *  forward rides its machine's relay socket (`sharedSocket`) or its own socket. */
function transportClient(sharedSocket: boolean): Promise<number> {
  const link: Uint8Array<ArrayBufferLike>[] = []
  const host = hostSession(link)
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
  return peakInFlight(ends, host.destination)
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
})

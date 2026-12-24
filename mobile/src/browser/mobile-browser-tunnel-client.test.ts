import { describe, expect, it, vi } from 'vitest'
import {
  BrowserNetworkTunnelOpcode,
  decodeBrowserNetworkTunnelFrame,
  decodeBrowserNetworkTunnelOpen,
  decodeBrowserNetworkTunnelWindowUpdate,
  encodeBrowserNetworkTunnelFrame,
  encodeBrowserNetworkTunnelWindowUpdate,
  type BrowserNetworkTunnelFrame
} from '../../../src/shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { MobileBrowserTunnelEvent } from '../../../src/shared/browser/network/tunnels/mobile-browser-tunnel-protocol'
import {
  MobileBrowserTunnelClient,
  type MobileBrowserTunnelStreamSink
} from './mobile-browser-tunnel-client'

function harness(onClosed?: () => void) {
  const sent: BrowserNetworkTunnelFrame[] = []
  let deliver: (frame: Uint8Array) => void = () => {}
  let emit: (event: MobileBrowserTunnelEvent) => void = () => {}
  const unsubscribe = vi.fn()
  const client = new MobileBrowserTunnelClient({
    channel: {
      send: (bytes) => {
        const frame = decodeBrowserNetworkTunnelFrame(bytes)
        if (frame) {
          sent.push(frame)
        }
        return true
      },
      onFrame: (listener) => {
        deliver = listener
        return () => {}
      }
    },
    subscribe: (onEvent) => {
      emit = onEvent
      return unsubscribe
    },
    onClosed
  })
  let generation = 0
  return {
    client,
    sent,
    unsubscribe,
    ready: (next: number) => {
      generation = next
      emit({ type: 'ready', tunnelGeneration: next, subscriptionId: `tunnel-${next}` })
    },
    emit: (event: MobileBrowserTunnelEvent) => emit(event),
    host: (
      opcode: BrowserNetworkTunnelOpcode,
      streamId: number,
      payload: Uint8Array = new Uint8Array()
    ) =>
      deliver(
        encodeBrowserNetworkTunnelFrame({ opcode, tunnelGeneration: generation, streamId, payload })
      ),
    sentOf: (opcode: BrowserNetworkTunnelOpcode) => sent.filter((frame) => frame.opcode === opcode)
  }
}

function sink() {
  return {
    opened: vi.fn<MobileBrowserTunnelStreamSink['opened']>(),
    data: vi.fn<MobileBrowserTunnelStreamSink['data']>(),
    end: vi.fn<MobileBrowserTunnelStreamSink['end']>(),
    closed: vi.fn<MobileBrowserTunnelStreamSink['closed']>()
  }
}

const KIB = 1024

describe('MobileBrowserTunnelClient', () => {
  it('opens a stream once the tunnel is ready and grants the host its window', () => {
    const tunnel = harness()
    const stream = sink()
    tunnel.client.open({ host: 'example.test', port: 443 }, stream)
    expect(tunnel.sent).toEqual([])

    tunnel.ready(7)
    const [open] = tunnel.sentOf(BrowserNetworkTunnelOpcode.Open)
    expect(open?.tunnelGeneration).toBe(7)
    expect(decodeBrowserNetworkTunnelOpen(open!.payload)).toEqual({
      host: 'example.test',
      port: 443
    })

    tunnel.host(BrowserNetworkTunnelOpcode.Opened, open!.streamId)
    expect(stream.opened).toHaveBeenCalledOnce()
    const [grant] = tunnel.sentOf(BrowserNetworkTunnelOpcode.WindowUpdate)
    expect(decodeBrowserNetworkTunnelWindowUpdate(grant!.payload)).toBe(256 * KIB)
  })

  it('sends page bytes only within the host credit, in 64 KiB frames', () => {
    const tunnel = harness()
    tunnel.ready(1)
    const handle = tunnel.client.open({ host: 'example.test', port: 80 }, sink())
    tunnel.host(BrowserNetworkTunnelOpcode.Opened, 1)

    handle.write(new Uint8Array(100 * KIB))
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.Data)).toEqual([])

    tunnel.host(
      BrowserNetworkTunnelOpcode.WindowUpdate,
      1,
      encodeBrowserNetworkTunnelWindowUpdate(80 * KIB)
    )
    expect(
      tunnel.sentOf(BrowserNetworkTunnelOpcode.Data).map((frame) => frame.payload.byteLength)
    ).toEqual([64 * KIB, 16 * KIB])

    handle.end()
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.HalfClose)).toEqual([])
    tunnel.host(
      BrowserNetworkTunnelOpcode.WindowUpdate,
      1,
      encodeBrowserNetworkTunnelWindowUpdate(20 * KIB)
    )
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.Data).at(-1)?.payload.byteLength).toBe(20 * KIB)
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.HalfClose)).toHaveLength(1)
  })

  it('hands host bytes to the page and returns their credit only once the page took them', () => {
    const tunnel = harness()
    tunnel.ready(1)
    const stream = sink()
    const opened = tunnel.client.open({ host: 'example.test', port: 80 }, stream)
    tunnel.host(BrowserNetworkTunnelOpcode.Opened, 1)

    tunnel.host(BrowserNetworkTunnelOpcode.Data, 1, new Uint8Array([1, 2, 3]))
    expect(stream.data).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]))
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.WindowUpdate)).toHaveLength(1)
    opened.written(3)
    const grants = tunnel.sentOf(BrowserNetworkTunnelOpcode.WindowUpdate)
    expect(decodeBrowserNetworkTunnelWindowUpdate(grants.at(-1)!.payload)).toBe(3)

    tunnel.host(BrowserNetworkTunnelOpcode.HalfClose, 1)
    expect(stream.end).toHaveBeenCalledOnce()
    tunnel.host(BrowserNetworkTunnelOpcode.Error, 1, new TextEncoder().encode('destination_error'))
    expect(stream.closed).toHaveBeenCalledWith('destination_error')
  })

  it('pauses the page while host credit is short, resumes when it drains, and fails past the cap', () => {
    const tunnel = harness()
    tunnel.ready(1)
    const stream = { ...sink(), drained: vi.fn() }
    const opened = tunnel.client.open({ host: 'example.test', port: 80 }, stream)
    tunnel.host(BrowserNetworkTunnelOpcode.Opened, 1)

    expect(opened.write(new Uint8Array(128 * KIB))).toBe(true)
    expect(opened.write(new Uint8Array(128 * KIB))).toBe(false)
    tunnel.host(
      BrowserNetworkTunnelOpcode.WindowUpdate,
      1,
      encodeBrowserNetworkTunnelWindowUpdate(64 * KIB)
    )
    expect(stream.drained).toHaveBeenCalledOnce()

    for (let i = 0; i < 6; i += 1) {
      opened.write(new Uint8Array(128 * KIB))
    }
    expect(opened.write(new Uint8Array(128 * KIB))).toBe(false)
    expect(stream.closed).toHaveBeenCalledWith('send_buffer_full')
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.Close)).toHaveLength(1)
  })

  it('holds at most one 256 KiB window of a 200 MB response on the phone, even when the host floods', () => {
    const tunnel = harness()
    tunnel.ready(1)
    let held = 0
    let maxHeld = 0
    let delivered = 0
    const stream = sink()
    stream.data.mockImplementation((bytes) => {
      held += bytes.byteLength
      delivered += bytes.byteLength
      maxHeld = Math.max(maxHeld, held)
    })
    const opened = tunnel.client.open({ host: 'example.test', port: 443 }, stream)
    tunnel.host(BrowserNetworkTunnelOpcode.Opened, 1)

    // The page drains 16 KiB per 64 KiB frame the host pushes without waiting for credit.
    const frame = new Uint8Array(64 * KIB)
    for (let sent = 0; sent < 200 * 1024 * KIB; sent += frame.byteLength) {
      tunnel.host(BrowserNetworkTunnelOpcode.Data, 1, frame)
      const taken = Math.min(held, 16 * KIB)
      held -= taken
      opened.written(taken)
    }

    expect(maxHeld).toBeLessThanOrEqual(256 * KIB)
    expect(delivered).toBeLessThan(512 * KIB)
    expect(stream.closed).toHaveBeenCalledWith('receive_window_exceeded')
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.Close)).toHaveLength(1)
  })

  it('answers host pings', () => {
    const tunnel = harness()
    tunnel.ready(1)
    tunnel.host(BrowserNetworkTunnelOpcode.Ping, 0, new Uint8Array([5]))
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.Pong)).toEqual([
      expect.objectContaining({ streamId: 0, payload: new Uint8Array([5]) })
    ])
  })

  it('ends open streams when the tunnel restarts on a new socket and numbers new ones afresh', () => {
    const tunnel = harness()
    tunnel.ready(1)
    const first = sink()
    tunnel.client.open({ host: 'example.test', port: 80 }, first)

    tunnel.ready(2)
    expect(first.closed).toHaveBeenCalledWith('tunnel_restarted')
    tunnel.client.open({ host: 'example.test', port: 80 }, sink())
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.Open).at(-1)).toEqual(
      expect.objectContaining({ tunnelGeneration: 2, streamId: 1 })
    )
  })

  it('ends open streams when the host closes the tunnel', () => {
    const tunnel = harness()
    tunnel.ready(1)
    const stream = sink()
    tunnel.client.open({ host: 'example.test', port: 80 }, stream)
    tunnel.emit({ type: 'closed', tunnelGeneration: 1 })
    expect(stream.closed).toHaveBeenCalledWith('tunnel_closed')
  })

  it('closes queued and open streams and unsubscribes on close', () => {
    const tunnel = harness()
    const queued = sink()
    tunnel.client.open({ host: 'example.test', port: 80 }, queued)
    tunnel.client.close()
    expect(queued.closed).toHaveBeenCalledWith('tunnel_closed')
    expect(tunnel.unsubscribe).toHaveBeenCalledOnce()
  })
})

describe('a tunnel the host closed', () => {
  it('fails new streams at once and reports the close, until a new socket replays the subscription', () => {
    const onClosed = vi.fn()
    const tunnel = harness(onClosed)
    tunnel.ready(3)
    tunnel.emit({ type: 'closed', tunnelGeneration: 3 })
    expect(onClosed).toHaveBeenCalledOnce()
    const late = sink()
    tunnel.client.open({ host: 'example.com', port: 443 }, late)
    expect(late.closed).toHaveBeenCalledWith('tunnel_closed')

    tunnel.ready(4)
    const replayed = sink()
    tunnel.client.open({ host: 'example.com', port: 443 }, replayed)
    expect(replayed.closed).not.toHaveBeenCalled()
    expect(tunnel.sentOf(BrowserNetworkTunnelOpcode.Open)).toHaveLength(1)
  })
})

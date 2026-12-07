import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RELAY_ADMISSION_BUDGETS } from '@orca-cloud/relay-contract/admission-budgets'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type WebSocket from 'ws'
import {
  ProcessQueuedByteBudget,
  wireSplice,
  type SpliceCloseInfo
} from './splice-forwarder.js'

class FakeTransportSocket extends EventEmitter {
  pause = vi.fn()
  resume = vi.fn()
  setNoDelay = vi.fn()
}

class FakeRelaySocket extends EventEmitter {
  readonly OPEN = 1
  readyState = 1
  bufferedAmount = 0
  readonly _socket = new FakeTransportSocket()
  readonly sent: Array<{ data: unknown; binary: boolean }> = []
  readonly close = vi.fn((_code?: number, _reason?: string) => {
    this.readyState = 3
  })
  readonly terminate = vi.fn(() => {
    this.readyState = 3
  })

  send(data: unknown, options?: { binary?: boolean }): void {
    this.sent.push({ data, binary: options?.binary === true })
  }
}

function asWebSocket(socket: FakeRelaySocket): WebSocket {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeRelaySocket implements the EventEmitter, readyState, bufferedAmount, send, close, terminate, and _socket contract read by wireSplice
  return socket as unknown as WebSocket
}

describe('wireSplice slow-link progress vs wedged eviction', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('keeps a slow link open while one large frame holds bufferedAmount flat past spliceWedgedTimeoutMs and drops in one step', () => {
    const client = new FakeRelaySocket()
    const host = new FakeRelaySocket()
    const closed: SpliceCloseInfo[] = []
    const budget = new ProcessQueuedByteBudget()

    const stop = wireSplice({
      client: asWebSocket(client),
      host: asWebSocket(host),
      budget,
      onClose: () => {},
      onClosed: (info) => closed.push(info)
    })

    try {
      // One 2 MiB frame in flight keeps ws bufferedAmount completely flat until the whole write completes.
      client.bufferedAmount = 2 * 1024 * 1024
      host.emit('message', Buffer.alloc(1024, 1), true)
      host.emit('message', Buffer.alloc(1024, 2), true)
      expect(client.sent).toHaveLength(0)

      // 15s (> 10s spliceWedgedTimeoutMs) with flat bufferedAmount still fits the 64 KiB/s (32s) deadline.
      vi.advanceTimersByTime(15_000)
      expect(closed).toEqual([])

      // Large write completes in one step; queued frames forward cleanly.
      client.bufferedAmount = 0
      vi.advanceTimersByTime(50)
      expect(client.sent).toHaveLength(2)
      expect(closed).toEqual([])
    } finally {
      stop()
    }
  })

  it('evicts a trickle reader below the minimum drain floor so it cannot hold relay queue budget indefinitely', () => {
    const client = new FakeRelaySocket()
    const host = new FakeRelaySocket()
    const closed: SpliceCloseInfo[] = []
    const budget = new ProcessQueuedByteBudget()

    wireSplice({
      client: asWebSocket(client),
      host: asWebSocket(host),
      budget,
      onClose: () => {},
      onClosed: (info) => closed.push(info)
    })

    client.bufferedAmount = RELAY_ADMISSION_BUDGETS.spliceHighWaterBytes + 4096
    host.emit('message', Buffer.alloc(64 * 1024, 1), true)
    expect(client.sent).toHaveLength(0)

    // Complete 13 KiB every 2s (~6.5 KiB/s, well below the 64 KiB/s floor) over 10s.
    for (let step = 0; step < 5; step++) {
      vi.advanceTimersByTime(2_000)
      client.bufferedAmount -= 13 * 1024
      vi.advanceTimersByTime(25)
    }

    expect(closed).toEqual([
      {
        code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED,
        reason: 'wedged relay link',
        trigger: 'wedged'
      }
    ])
  })

  it('evicts a stalled link after spliceWedgedTimeoutMs even if bufferedAmount jitters upward without new drain progress', () => {
    const client = new FakeRelaySocket()
    const host = new FakeRelaySocket()
    const closed: SpliceCloseInfo[] = []
    const budget = new ProcessQueuedByteBudget()

    wireSplice({
      client: asWebSocket(client),
      host: asWebSocket(host),
      budget,
      onClose: () => {},
      onClosed: (info) => closed.push(info)
    })

    const stalledLevel = RELAY_ADMISSION_BUDGETS.spliceHighWaterBytes + 4096
    client.bufferedAmount = stalledLevel
    host.emit('message', Buffer.alloc(1024, 1), true)
    expect(client.sent).toHaveLength(0)

    // Upward bump (e.g., control frame) returning to stalledLevel must not reset the wedge window.
    vi.advanceTimersByTime(4_000)
    client.bufferedAmount = stalledLevel + 128
    vi.advanceTimersByTime(50)
    client.bufferedAmount = stalledLevel
    vi.advanceTimersByTime(RELAY_ADMISSION_BUDGETS.spliceWedgedTimeoutMs - 4_000 + 50)

    expect(closed).toEqual([
      {
        code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED,
        reason: 'wedged relay link',
        trigger: 'wedged'
      }
    ])
  })
})

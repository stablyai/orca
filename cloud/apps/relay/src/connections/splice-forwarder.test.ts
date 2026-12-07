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

  it('keeps an actively draining slow link open past spliceWedgedTimeoutMs', () => {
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
      // Push bufferedAmount past highWater so incoming host frames queue.
      client.bufferedAmount = RELAY_ADMISSION_BUDGETS.spliceHighWaterBytes + 4096
      host.emit('message', Buffer.alloc(1024, 1), true)
      host.emit('message', Buffer.alloc(1024, 2), true)
      host.emit('message', Buffer.alloc(1024, 3), true)
      expect(client.sent).toHaveLength(0)

      // Drain steadily over 14 seconds (well past the 10s spliceWedgedTimeoutMs) without emptying until the end.
      for (let step = 0; step < 7; step++) {
        vi.advanceTimersByTime(2_000)
        client.bufferedAmount = Math.max(
          RELAY_ADMISSION_BUDGETS.spliceLowWaterBytes + 1024,
          client.bufferedAmount - 1024
        )
        vi.advanceTimersByTime(50)
      }

      expect(closed).toEqual([])
      expect(client.close).not.toHaveBeenCalled()

      // Drop below lowWater so queued frames flush cleanly.
      client.bufferedAmount = 0
      vi.advanceTimersByTime(50)
      expect(client.sent).toHaveLength(3)
      expect(closed).toEqual([])
    } finally {
      stop()
    }
  })

  it('still evicts a genuinely stalled link with zero drain progress after spliceWedgedTimeoutMs', () => {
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
    host.emit('message', Buffer.alloc(1024, 1), true)
    expect(client.sent).toHaveLength(0)

    // Keep bufferedAmount completely frozen past spliceWedgedTimeoutMs.
    vi.advanceTimersByTime(RELAY_ADMISSION_BUDGETS.spliceWedgedTimeoutMs + 100)

    expect(closed).toEqual([
      {
        code: RELAY_CLOSE_CODE.LIMIT_EXCEEDED,
        reason: 'wedged relay link',
        trigger: 'wedged'
      }
    ])
  })
})

// Guards #51086 (bot chats now relay too): a relay paused at its cap asks its client for acks on a
// backoff; while the client's stream is backed up it neither asks nor polls, however long that
// lasts, and asks again once the stream drains.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderRelayAttachment, type ProviderRelayStream } from './provider-relay-attachment'

afterEach(() => {
  vi.useRealTimers()
})

describe('paused relay ack nudges', () => {
  it('wait on a backed-up stream without polling, and ask again once it drains', () => {
    vi.useFakeTimers()
    let backedUp = true
    let writes = 0
    const drains = new Set<() => void>()
    const socket: ProviderRelayStream['socket'] = {
      write: () => {
        writes += 1
        return !backedUp
      },
      once: (event, listener) => {
        if (event === 'drain') {
          drains.add(listener)
        }
        return socket
      },
      off: (_event, listener) => {
        drains.delete(listener)
        return socket
      },
      destroyed: false,
      get writableNeedDrain() {
        return backedUp
      }
    }
    const attachment = new ProviderRelayAttachment('app', { socket }, 'r-1', () => {})
    attachment.whilePaused(true, () => 7)
    // 100 minutes at a stalled client: nothing asked, no timer left polling, one drain wait.
    vi.advanceTimersByTime(100 * 60_000)
    expect(writes).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(drains.size).toBe(1)
    backedUp = false
    const [drain] = drains
    drains.clear()
    drain?.()
    expect(writes).toBe(1)
    attachment.release()
    expect(vi.getTimerCount()).toBe(0)
    expect(drains.size).toBe(0)
  })

  it('runs no timer at N and 10N paused relays with nothing to ask, and recovers after >6 unanswered nudges', () => {
    vi.useFakeTimers()
    for (const relays of [100, 1_000]) {
      const socket: ProviderRelayStream['socket'] = {
        write: () => true,
        once: () => socket,
        off: () => socket,
        destroyed: false,
        writableNeedDrain: false
      }
      const attachments = Array.from(
        { length: relays },
        (_, index) => new ProviderRelayAttachment('app', { socket }, `r-${index}`, () => {})
      )
      // Replaying (nothing ackable yet): no timer at all, however long it takes.
      for (const attachment of attachments) {
        attachment.whilePaused(true, () => null)
      }
      expect(vi.getTimerCount()).toBe(0)
      for (const attachment of attachments) {
        attachment.release()
      }
    }

    // STA-20127: a pressure-paused relay whose client temporarily fails to ack for >6 nudges
    // keeps backing off to 30s and resumes cleanly once the temporary failure clears.
    let recovered = false
    let resumed = false
    let asks = 0
    const socket: ProviderRelayStream['socket'] = {
      write: () => {
        asks += 1
        if (recovered && !resumed) {
          resumed = true
          attachment.whilePaused(false, () => null)
        }
        return true
      },
      once: () => socket,
      off: () => socket,
      destroyed: false,
      writableNeedDrain: false
    }
    const attachment = new ProviderRelayAttachment('app', { socket }, 'r-recover', () => {})
    attachment.whilePaused(true, () => (resumed ? null : 7))
    // Advance past >6 unanswered nudge cycles (2+4+8+16+30+30+30+30 = 150s -> 8 asks).
    vi.advanceTimersByTime(155_000)
    expect(asks).toBeGreaterThan(6)
    expect(resumed).toBe(false)
    // Temporary failure clears; the next backed-off nudge triggers recovery and clears all timers.
    recovered = true
    vi.advanceTimersByTime(30_000)
    expect(resumed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    attachment.release()
  })
})

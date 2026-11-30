// Guards #51086 (bot chats now relay too): a relay paused at its cap asks its client for acks on a
// backoff; while the client's stream is backed up it neither asks nor polls, however long that
// lasts, and asks again once the stream drains. A client that reads but never acks gets a bounded
// number of asks for one unchanged seq, then none (#52836 made this reachable on Windows).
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

  it('stop asking a reading client that never acks one unchanged seq', () => {
    vi.useFakeTimers()
    let writes = 0
    const socket: ProviderRelayStream['socket'] = {
      write: () => {
        writes += 1
        return true
      },
      once: () => socket,
      off: () => socket,
      destroyed: false,
      writableNeedDrain: false
    }
    const attachments = Array.from(
      { length: 100 },
      (_, i) => new ProviderRelayAttachment('app', { socket }, `r-${i}`, () => {})
    )
    for (const attachment of attachments) {
      attachment.whilePaused(true, () => 7)
    }
    vi.advanceTimersByTime(100 * 60_000)
    // Six asks each over the first ~90 s, then silence: no frames and no timer left polling.
    expect(writes).toBe(600)
    expect(vi.getTimerCount()).toBe(0)
    for (const attachment of attachments) {
      attachment.release()
    }
  })

  it('keep that bound when the stream keeps backing up and draining', () => {
    vi.useFakeTimers()
    let backedUp = false
    let writes = 0
    const drains = new Set<() => void>()
    const socket: ProviderRelayStream['socket'] = {
      write: () => {
        writes += 1
        return true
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
    const attachments = Array.from(
      { length: 100 },
      (_, i) => new ProviderRelayAttachment('app', { socket }, `r-${i}`, () => {})
    )
    for (const attachment of attachments) {
      attachment.whilePaused(true, () => 7)
    }
    for (let cycle = 0; cycle < 200; cycle += 1) {
      backedUp = true
      vi.advanceTimersByTime(30_000)
      backedUp = false
      const waiting = [...drains]
      drains.clear()
      for (const drain of waiting) {
        drain()
      }
    }
    expect(writes).toBe(600)
    expect(vi.getTimerCount()).toBe(0)
    expect(drains.size).toBe(0)
    for (const attachment of attachments) {
      attachment.release()
    }
  })
})

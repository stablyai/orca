import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RelayClientSocketEvents } from '../../../../../src/shared/remote-runtime/relay/client/relay-client-platform'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('expo-network', () => ({}))

const { RelayFrontDoorMemory } = await import('./relay-front-door-memory')
const { openRelaySocketWithFallback } = await import('./relay-front-door-race')

const EDGE = 'wss://edge.relay.orca.dev/v1/connect/AbCdEf0123_-xyZ9'
const CN = 'wss://cn.relay.orca.dev/v1/connect/AbCdEf0123_-xyZ9'
const HEADERS = { authorization: 'Bearer invite' }
const BUSY = JSON.stringify({ type: 'relay-hello', ok: false, code: 4429 })

function phone(stored: string | null = null) {
  const disk = { value: stored }
  const place = { network: 'WIFI:10.0.0' }
  const newMemory = () =>
    new RelayFrontDoorMemory({
      readNetwork: async () => place.network,
      load: async () => disk.value,
      save: async (value) => {
        disk.value = value
      },
      now: Date.now
    })
  let memory = newMemory()
  const dial = async (url = EDGE) => {
    const seen: string[] = []
    const legs: {
      url: string
      headers?: Record<string, string>
      events: RelayClientSocketEvents
      sent: unknown[]
      closed: boolean
    }[] = []
    const socket = openRelaySocketWithFallback(
      url,
      {
        onOpen: () => {
          seen.push('open')
          socket.send('credential')
        },
        onMessage: (data) => seen.push(`message:${String(data)}`),
        onError: () => seen.push('error'),
        onClose: (code) => seen.push(`close:${code}`)
      },
      HEADERS,
      (legUrl, events, headers) => {
        const sent: unknown[] = []
        const leg = { url: legUrl, headers, events, sent, closed: false }
        legs.push(leg)
        return {
          OPEN: 1,
          readyState: 1,
          bufferedAmount: 0,
          send: (frame) => leg.sent.push(frame),
          close: () => {
            leg.closed = true
          }
        }
      },
      memory
    )
    await vi.advanceTimersByTimeAsync(0)
    return { socket, legs, seen, urls: () => legs.map((leg) => leg.url) }
  }
  // A dial whose leading address is refused and whose other address answers.
  const blockedDial = async () => {
    const d = await dial()
    d.legs[0].events.onClose(1006, '')
    await vi.advanceTimersByTimeAsync(0)
    const last = d.legs.at(-1)!
    last.events.onOpen()
    last.events.onMessage('hello')
    await vi.advanceTimersByTimeAsync(0)
    d.socket.close()
    return d.urls()
  }
  return {
    dial,
    blockedDial,
    disk,
    place,
    restart: () => {
      memory = newMemory()
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('relay front door fallback', () => {
  it.each([
    'wss://relay.example.com/v1/connect/AbCdEf0123_-xyZ9',
    'wss://edge.relay.orca.dev.evil.example/v1/connect/AbCdEf0123_-xyZ9',
    'wss://edge.relay.orca.dev:8443/v1/connect/AbCdEf0123_-xyZ9',
    'wss://edge.relay.orca.dev@evil.example/v1/connect/AbCdEf0123_-xyZ9',
    'ws://edge.relay.orca.dev/v1/connect/AbCdEf0123_-xyZ9'
  ])('never adds a host to a dial of %s', async (url) => {
    const { legs, urls, seen } = await phone().dial(url)
    await vi.advanceTimersByTimeAsync(60_000)
    legs[0].events.onClose(1006, '')
    expect(urls()).toEqual([url])
    expect(seen).toEqual(['close:1006'])
  })

  it('dials once when the given address opens in time', async () => {
    const { legs, urls } = await phone().dial()
    await vi.advanceTimersByTimeAsync(1_900)
    legs[0].events.onOpen()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(urls()).toEqual([EDGE])
  })

  it('gives the credential only to the leg that wins, once', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(legs[1]).toMatchObject({ url: CN, headers: undefined, sent: [] })
    legs[0].events.onOpen()
    legs[1].events.onOpen()
    expect(legs[1]).toMatchObject({ sent: [], closed: true })
    legs[1].events.onClose(1006, '')
    legs[0].events.onMessage('hello')
    expect(seen).toEqual(['open', 'message:hello'])
  })

  it('falls back to a slow leading leg that already holds the invite', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(2_000)
    legs[1].events.onOpen()
    expect(legs[0].closed).toBe(false)
    legs[1].events.onMessage(BUSY)
    legs[1].events.onClose(4429, '')
    legs[0].events.onOpen()
    legs[0].events.onMessage('hello')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen).toEqual(['open', 'open', 'message:hello'])
    expect(legs[0].closed).toBe(false)
  })

  it('passes a busy answer on once the leading leg cannot be holding the invite', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(2_000)
    legs[1].events.onOpen()
    legs[1].events.onMessage(BUSY)
    legs[1].events.onClose(4429, '')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(seen).toEqual(['open', `message:${BUSY}`, 'error', 'close:4429'])
    expect(legs[0].closed).toBe(true)
  })

  it('waits for the leading leg when the second is cut before any answer', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(2_000)
    legs[1].events.onOpen()
    legs[1].events.onClose(4401, 'first frame timeout')
    legs[0].events.onOpen()
    legs[0].events.onMessage('hello')
    expect(seen).toEqual(['open', 'open', 'message:hello'])
  })

  it('drops a leading leg still in flight once the second is admitted', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(2_000)
    legs[1].events.onOpen()
    legs[1].events.onMessage('hello')
    legs[0].events.onOpen()
    legs[0].events.onMessage('late')
    expect(seen).toEqual(['open', 'message:hello'])
    expect(legs[0].closed).toBe(true)
  })

  it('reports one failure, with the leading close, when neither address works', async () => {
    const { legs, seen } = await phone().dial()
    legs[0].events.onError()
    legs[0].events.onClose(1015, '')
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([])
    legs[1].events.onError()
    legs[1].events.onClose(1006, '')
    expect(seen).toEqual(['error', 'close:1015'])
  })

  it('stops dialing the second address on every retry while both fail', async () => {
    const p = phone()
    const failingDial = async () => {
      const d = await p.dial()
      for (const leg of [0, 1]) {
        d.legs[leg]?.events.onClose(1006, '')
        await vi.advanceTimersByTimeAsync(0)
      }
      expect(d.seen).toEqual(['error', 'close:1006'])
      return d.legs.length
    }
    expect(await failingDial()).toBe(2)
    expect(await failingDial()).toBe(1)
    p.place.network = 'CELLULAR'
    expect(await failingDial()).toBe(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await failingDial()).toBe(2)
  })

  it('leads with what works after two losses, per network, across restarts, for a day', async () => {
    const p = phone()
    expect(await p.blockedDial()).toEqual([EDGE, CN])
    expect(p.disk.value).toBeNull()
    expect(await p.blockedDial()).toEqual([EDGE, CN])
    p.restart()
    expect((await p.dial()).legs[0]).toMatchObject({ url: CN, headers: HEADERS })
    p.place.network = 'WIFI:192.168.1'
    expect((await p.dial()).urls()).toEqual([EDGE])
    p.place.network = 'WIFI:10.0.0'
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect((await p.dial()).urls()).toEqual([EDGE])
  })

  it('ignores a remembered host that is not ours', async () => {
    const stored = JSON.stringify({ 'WIFI:10.0.0': { host: 'evil.example', at: Date.now() } })
    expect((await phone(stored).dial()).urls()).toEqual([EDGE])
  })
})

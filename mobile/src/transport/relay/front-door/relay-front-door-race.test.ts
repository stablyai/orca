import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RelayClientSocketEvents } from '../../../../../src/shared/remote-runtime/relay/client/relay-client-platform'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('expo-network', () => ({}))

const { RelayFrontDoorMemory } = await import('./relay-front-door-memory')
const { openRelaySocketWithFallback } = await import('./relay-front-door-race')

const EDGE = 'wss://edge.relay.orca.dev/v1/connect/AbCdEf0123_-xyZ9'
const CN = 'wss://cn.relay.orca.dev/v1/connect/AbCdEf0123_-xyZ9'
const HEADERS = { authorization: 'Bearer invite' }
const hello = (code: number) => JSON.stringify({ type: 'relay-hello', ok: false, code })
const BUSY = hello(4429)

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
  const dial = async (url = EDGE, kind: 'invite' | 'resume' = 'invite') => {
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
      kind,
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
    memory: () => memory,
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
    await vi.advanceTimersByTimeAsync(3_499)
    legs[0].events.onOpen()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(urls()).toEqual([EDGE])
  })

  it('gives the credential only to the leg that wins, once', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
    expect(legs[1]).toMatchObject({ url: CN, headers: undefined, sent: [] })
    legs[0].events.onOpen()
    legs[1].events.onOpen()
    expect(legs[1]).toMatchObject({ sent: [], closed: true })
    legs[1].events.onClose(1006, '')
    legs[0].events.onMessage('hello')
    expect(seen).toEqual(['open', 'message:hello'])
  })

  // The live edge answers a held invite 4401, as it does a spent one; newer edges answer 4429.
  it.each([4401, 4429])('waits for the leg holding the invite after a hello %i', async (code) => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
    legs[1].events.onOpen()
    expect(legs[0].closed).toBe(false)
    legs[1].events.onMessage(hello(code))
    legs[1].events.onClose(code, '')
    legs[0].events.onOpen()
    legs[0].events.onMessage('hello')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen).toEqual(['open', 'open', 'message:hello'])
    expect(legs[0].closed).toBe(false)
  })

  it.each([4401, 4429])(
    'keeps the open leg being admitted when the other hears %i',
    async (code) => {
      const { legs, seen } = await phone().dial()
      await vi.advanceTimersByTimeAsync(3_500)
      legs[1].events.onOpen()
      legs[0].events.onOpen()
      // No close follows, and the computer attaches after longer than a refusal is held.
      legs[0].events.onMessage(hello(code))
      expect(legs[0].closed).toBe(true)
      await vi.advanceTimersByTimeAsync(9_000)
      expect(legs[1].closed).toBe(false)
      legs[1].events.onMessage('hello')
      expect(seen).toEqual(['open', 'message:hello'])
    }
  )

  it('calls an unconfirmed refusal busy, so a good invite is never thrown away', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
    legs[1].events.onOpen()
    legs[1].events.onMessage(hello(4401))
    legs[1].events.onClose(4401, '')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(seen).toEqual(['open', `message:${BUSY}`, 'error', 'close:4429'])
    expect(legs[0].closed).toBe(true)
  })

  it('does not call the invite refused when the leading leg died after presenting it', async () => {
    const { legs, seen } = await phone().dial()
    legs[0].events.onClose(1006, '')
    await vi.advanceTimersByTimeAsync(0)
    legs[1].events.onOpen()
    legs[1].events.onMessage(hello(4401))
    expect(seen).toEqual(['open', `message:${BUSY}`])
  })

  it('stops holding a refusal as soon as the other leg dies', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
    legs[1].events.onOpen()
    legs[1].events.onMessage(hello(4401))
    expect(seen).toEqual(['open'])
    legs[0].events.onClose(1006, '')
    expect(seen).toEqual(['open', `message:${BUSY}`, 'error', 'close:4429'])
  })

  it('passes a refusal on at once when both legs, or the only leg, are refused', async () => {
    const refuse = ({ events }: { events: RelayClientSocketEvents }) => {
      events.onOpen()
      events.onMessage(hello(4401))
      events.onClose(4401, '')
    }
    const both = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
    refuse(both.legs[1])
    refuse(both.legs[0])
    expect(both.seen).toEqual(['open', 'open', `message:${hello(4401)}`, 'error', 'close:4401'])
    const only = await phone().dial()
    refuse(only.legs[0])
    expect(only.seen).toEqual(['open', `message:${hello(4401)}`, 'error', 'close:4401'])
  })

  it('reports a second leg cut before any answer when the leading leg stays silent', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
    legs[1].events.onOpen()
    // Too late a first frame: the edge's bare 4401 is no verdict on the credential.
    legs[1].events.onClose(4401, 'first frame timeout')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(seen).toEqual(['open', 'error', 'close:1006'])
  })

  it('sends the credential in the second upgrade only when the leading leg is gone', async () => {
    const refused = await phone().dial()
    refused.legs[0].events.onClose(1006, '')
    await vi.advanceTimersByTimeAsync(0)
    expect(refused.legs[1].headers).toEqual(HEADERS)
    refused.legs[1].events.onOpen()
    refused.legs[1].events.onClose(4401, '')
    expect(refused.seen).toEqual(['open', 'error', 'close:4401'])
  })

  it('ends a resume race at the first leg to open, keeping one place on the computer', async () => {
    const { legs } = await phone().dial(EDGE, 'resume')
    await vi.advanceTimersByTimeAsync(3_500)
    legs[1].events.onOpen()
    expect(legs[0].closed).toBe(true)
  })

  it('waits for the leading leg when the second is cut before any answer', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
    legs[1].events.onOpen()
    legs[1].events.onClose(4401, 'first frame timeout')
    legs[0].events.onOpen()
    legs[0].events.onMessage('hello')
    expect(seen).toEqual(['open', 'open', 'message:hello'])
  })

  it('drops a leading leg still in flight once the second is admitted', async () => {
    const { legs, seen } = await phone().dial()
    await vi.advanceTimersByTimeAsync(3_500)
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

  it('still tries the second address after the stagger while the hold is on', async () => {
    const p = phone()
    const failed = await p.dial()
    for (const leg of [0, 1]) {
      failed.legs[leg].events.onClose(1006, '')
      await vi.advanceTimersByTimeAsync(0)
    }
    const resumed = await p.dial()
    await vi.advanceTimersByTimeAsync(3_500)
    expect(resumed.urls()).toEqual([EDGE, CN])
  })

  it('leads with what works after two losses a minute apart, per network, for a day', async () => {
    const p = phone()
    expect(await p.blockedDial()).toEqual([EDGE, CN])
    // One bad moment slows every open dial: these are the same evidence.
    await Promise.all([p.blockedDial(), p.blockedDial()])
    await vi.advanceTimersByTimeAsync(59_000)
    expect(await p.blockedDial()).toEqual([EDGE, CN])
    expect(p.disk.value).toBeNull()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await p.blockedDial()).toEqual([EDGE, CN])
    p.restart()
    expect((await p.dial()).legs[0]).toMatchObject({ url: CN, headers: HEADERS })
    p.place.network = 'WIFI:192.168.1'
    expect((await p.dial()).urls()).toEqual([EDGE])
    p.place.network = 'WIFI:10.0.0'
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect((await p.dial()).urls()).toEqual([EDGE])
  })

  it('remembers a second address that answers but is too slow for the first frame', async () => {
    const p = phone()
    for (let dials = 0; dials < 2; dials++) {
      const { legs, seen } = await p.dial(EDGE, 'resume')
      await vi.advanceTimersByTimeAsync(3_500)
      legs[1].events.onOpen()
      legs[1].events.onClose(4401, 'first frame timeout')
      expect(seen).toEqual(['open', 'error', 'close:1006'])
      await vi.advanceTimersByTimeAsync(60_000)
    }
    // Leading, it carries the credential in its headers and has no first frame to miss.
    expect((await p.dial(EDGE, 'resume')).legs[0]).toMatchObject({ url: CN, headers: HEADERS })
  })

  it('forgets expired networks on load, so an unaffected phone stops waiting', async () => {
    const at = Date.now() - 24 * 60 * 60 * 1000
    const p = phone(JSON.stringify({ 'WIFI:10.0.0': { host: 'cn.relay.orca.dev', at } }))
    await p.dial()
    const memory = p.memory()
    expect(memory.preferredHost()).toBeNull()
  })

  it('ignores a remembered host that is not ours', async () => {
    const stored = JSON.stringify({ 'WIFI:10.0.0': { host: 'evil.example', at: Date.now() } })
    expect((await phone(stored).dial()).urls()).toEqual([EDGE])
  })
})

// What a teammate's client, modified or just busy, can cost the owner's computer over its one link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import {
  startShareHostWiring,
  type ShareDevice
} from '../testing/share-link-with-lanes.test-fixtures'

withTeamSharingOn()

const KIB = 1024
const MIB = 1024 * KIB
const cleanups: (() => void)[] = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.useRealTimers()
})

type Host = ReturnType<typeof startShareHostWiring>

const settle = () => vi.advanceTimersByTimeAsync(0)

async function linkOf(host: Host, device: ShareDevice) {
  const link = host.openLink(device)
  await settle()
  expect(link.events.signedIn).toBe(true)
  return link
}

describe('a client that misuses its lanes', () => {
  it('lanes that never sign in close after 10 s, and leave the rest of the computer’s connections room', async () => {
    const host = startShareHostWiring(cleanups)
    // Together more than the 256 sockets the whole process may hold.
    for (let index = 0; index < 5; index += 1) {
      const link = await linkOf(host, await host.share(`bot-${index}`, 'ann'))
      const lanes = Array.from({ length: 70 }, () => link.openRaw())
      await settle()
      expect(lanes.filter(({ closed }) => closed === null)).toHaveLength(64)
      expect(lanes.filter(({ closed }) => closed === 1013)).toHaveLength(6)
    }
    await linkOf(host, await host.share('bot-1', 'bob'))
    expect(host.wiring.connectionCount).toBe(5 * 65 + 1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(host.wiring.connectionCount).toBe(6)
  })

  it('a device signs in once on a link: not again on a lane, nor as the link’s own', async () => {
    const host = startShareHostWiring(cleanups)
    const [first, second] = [await host.share('bot-1', 'ann'), await host.share('bot-2', 'ann')]
    const link = await linkOf(host, first)
    const lane = link.signIn(second)
    const again = link.signIn(second)
    const own = link.signIn(first)
    await settle()
    expect(lane).toMatchObject({ signedIn: true, failed: null })
    expect(again.signedIn).toBe(false)
    expect(own.signedIn).toBe(false)
    expect(host.wiring.connectionCount).toBe(2)
    // Its lane gone, it may sign in anew.
    lane.close()
    const back = link.signIn(second)
    await settle()
    expect(back.signedIn).toBe(true)
  })

  it('a lane whose owner fails on hearing it closed leaves an error in the log and nothing uncaught', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const host = startShareHostWiring(cleanups)
    const link = await linkOf(host, await host.share('bot-1', 'ann'))
    const failure = new Error('listener failed')
    link.signIn(await host.share('bot-2', 'ann'), () => {
      throw failure
    })
    await settle()
    host.wiring.closeLanes()
    await settle()
    expect(logged).toHaveBeenCalledWith(expect.any(String), failure)
    logged.mockRestore()
  })

  it('a closed lane takes nothing more to send', async () => {
    const host = startShareHostWiring(cleanups)
    const link = await linkOf(host, await host.share('bot-1', 'ann'))
    const lane = link.signIn(await host.share('bot-2', 'ann'))
    await settle()
    expect(lane.call('{"id":"1","method":"status.get"}')).toBe(true)
    lane.close()
    expect(lane.call('{"id":"2","method":"status.get"}')).toBe(false)
  })

  it('a lane whose link ends is closed at once, and its owner told, with no moment to send in between', async () => {
    const host = startShareHostWiring(cleanups)
    const link = await linkOf(host, await host.share('bot-1', 'ann'))
    const lane = link.signIn(await host.share('bot-2', 'ann'))
    await settle()
    expect(lane.state()).toBe('open')
    link.endLanes()
    expect(lane.state()).toBe('closed')
    expect(lane.call('{"id":"1","method":"status.get"}')).toBe(false)
    expect(lane.sendBinary(new Uint8Array(1))).toBe(false)
    expect(lane.failed).toBe('relay_outer_1006')
  })

  it('a client that opens and closes lanes in a loop gets 64, then one a second', async () => {
    const host = startShareHostWiring(cleanups)
    const link = await linkOf(host, await host.share('bot-1', 'ann'))
    const openAndClose = async (times: number) => {
      let opened = 0
      for (let index = 0; index < times; index += 1) {
        const lane = link.openRaw()
        await settle()
        opened += lane.closed === null ? 1 : 0
        lane.close()
      }
      return opened
    }
    expect(await openAndClose(100)).toBe(64)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await openAndClose(10)).toBe(3)
  })

  it('a lane holds no more than a sign-in before one, and no message in tiny or empty pieces', async () => {
    const host = startShareHostWiring(cleanups)
    const link = await linkOf(host, await host.share('bot-1', 'ann'))
    const large = link.openRaw()
    large.send('x'.repeat(33 * KIB))
    const pieces = link.openRaw()
    // Lane 2, text, more to come: first with nothing in it.
    link.sendFrame(Uint8Array.from([0x6c, 1, 2, 1, 2, 0, 0, 0]))
    await settle()
    expect(large.closed).toBe(1009)
    expect(pieces.closed).toBe(1009)
    expect(host.wiring.connectionCount).toBe(1)
  })

  it('while the owner’s switch is off, a lane frame is bytes the computer doesn’t know, as before', async () => {
    const host = startShareHostWiring(cleanups, () => false)
    const link = await linkOf(host, await host.share('bot-1', 'ann'))
    const lane = link.signIn(await host.share('bot-2', 'ann'))
    await settle()
    // Its opening, then its hello.
    expect(host.unknownBinary.map((bytes) => bytes[2])).toEqual([1, 2])
    expect(host.wiring.connectionCount).toBe(1)
    // One that raced the switch gives up, for a link of its own.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(lane).toMatchObject({ signedIn: false, failed: 'relay_outer_1013' })
  })

  it('turned off, every lane ends, signed in or not, and none opens on that link again', async () => {
    let on = true
    const host = startShareHostWiring(cleanups, () => on)
    const link = await linkOf(host, await host.share('bot-1', 'ann'))
    const lane = link.signIn(await host.share('bot-2', 'ann'))
    const unsigned = link.openRaw()
    await settle()
    expect(lane.signedIn).toBe(true)
    on = false
    host.wiring.closeLanes()
    const later = link.openRaw()
    await settle()
    expect(lane.failed).toBe('relay_outer_1013')
    expect([unsigned.closed, later.closed]).toEqual([1013, 1013])
    expect(link.events.closed).toBeNull()
    expect(host.wiring.connectionCount).toBe(1)
    expect(host.unknownBinary).toEqual([])
  })
})

describe('one busy share on a link', () => {
  async function busyAndQuiet() {
    const host = startShareHostWiring(cleanups)
    const [first, second, third] = [
      await host.share('bot-1', 'ann'),
      await host.share('bot-2', 'ann'),
      await host.share('bot-3', 'ann')
    ]
    const link = await linkOf(host, first)
    const [busy, quiet] = [link.signIn(second), link.signIn(third)]
    link.call('{"id":"1","method":"files.read"}')
    await settle()
    busy.call('{"id":"1","method":"files.read"}')
    quiet.call('{"id":"1","method":"files.read"}')
    await settle()
    busy.received.length = quiet.received.length = 0
    link.network.holds = true
    return {
      link,
      busy,
      quiet,
      send: (from: ShareDevice, bytes: number) =>
        host.senders.get(from.deviceId)!(new Uint8Array(bytes)),
      first,
      second,
      third
    }
  }

  it('lets another’s urgent answer, then its ordinary one, past what the busy one has waiting', async () => {
    const { link, busy, quiet, send, second, third } = await busyAndQuiet()
    for (let index = 0; index < 5; index += 1) {
      send(second, 4 * MIB)
    }
    quiet.call('{"id":"2","method":"status.get"}')
    send(third, 10)
    const step = async () => {
      link.letThrough(256 * KIB)
      await vi.advanceTimersByTimeAsync(25)
    }
    for (let steps = 0; quiet.received.length < 2; steps += 1) {
      expect(steps).toBeLessThan(8)
      await step()
    }
    expect(quiet.received).toEqual(['{"id":"2","method":"status.get"}', 10])
    expect(busy.received).toEqual([])
    // Its own urgent answer can't pass what it already sealed: every frame still opens, in order.
    busy.call('{"id":"3","method":"status.get"}')
    for (let steps = 0; steps < 120; steps += 1) {
      await step()
    }
    expect(busy.received.filter((item) => item === 4 * MIB)).toHaveLength(5)
    expect(busy.received.slice(0, 3)).toContain('{"id":"3","method":"status.get"}')
    expect(busy.failed).toBeNull()
  })

  it('that carries the link lets the others’ urgent answers go next, and their ordinary ones in turn', async () => {
    const { link, quiet, send, first, third } = await busyAndQuiet()
    for (let index = 0; index < 5; index += 1) {
      send(first, 4 * MIB)
    }
    quiet.call('{"id":"2","method":"status.get"}')
    send(third, 10)
    const step = async (bytes: number) => {
      link.letThrough(bytes)
      await vi.advanceTimersByTimeAsync(25)
    }
    // The first is on the wire already. Then the urgent one, ahead of the second.
    await step(4 * MIB)
    await step(1)
    expect(quiet.received).toEqual(['{"id":"2","method":"status.get"}'])
    await step(4 * MIB)
    await step(1)
    expect(quiet.received).toEqual(['{"id":"2","method":"status.get"}', 10])
  })

  it('that overflows ends alone', async () => {
    const { link, busy, quiet, send, second } = await busyAndQuiet()
    for (let index = 0; index < 18; index += 1) {
      send(second, 4 * MIB)
    }
    quiet.call('{"id":"2","method":"status.get"}')
    for (let steps = 0; steps < 60; steps += 1) {
      link.letThrough(256 * KIB)
      await vi.advanceTimersByTimeAsync(25)
    }
    expect(busy.failed).toBe('relay_outer_1013')
    expect(quiet.failed).toBeNull()
    expect(quiet.received).toEqual(['{"id":"2","method":"status.get"}'])
    expect(link.events.closed).toBeNull()
  })
})

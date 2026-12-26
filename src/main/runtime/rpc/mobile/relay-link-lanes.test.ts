// What a teammate's client, modified or just busy, can cost the owner's computer over its one link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import {
  startShareHostWiring,
  type ShareDevice
} from '../testing/share-link-with-lanes.test-fixtures'

withTeamSharingOn()

const KIB = 1024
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
})

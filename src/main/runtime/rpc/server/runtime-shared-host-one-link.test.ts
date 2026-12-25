// Agents shared from one computer, over the real Relay path with a stand-in cell that admits only so
// many connections: each teammate's Orca holds one link, on which every share still signs in alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import type * as LanesModule from '../../../../shared/remote-runtime/protocol/relay-link-lanes'
import { createDefaultLocalOrcaProfile } from '../../../../shared/orca-profiles/orca-profiles'
import { initializeActiveTeamProfile } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { SHARED_HOST_ONE_LINK_TEST_SWITCH } from '../../../bots/team-share/shared-host-one-link-switch'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import {
  startShareHostBehindCappedCell,
  type TestShare
} from '../testing/share-host-behind-capped-cell.test-fixtures'
import {
  teammateDesktop,
  type OpenedShare,
  type ShareHost
} from '../testing/teammate-desktop.test-fixtures'

const limits = vi.hoisted(() => ({ lanes: 64 }))
vi.mock('../../../../shared/remote-runtime/protocol/relay-link-lanes', async (original) => ({
  ...(await original<typeof LanesModule>()),
  get MAX_LANES_PER_LINK() {
    return limits.lanes
  }
}))

withTeamSharingOn()
// The owner's half of the switch; each desktop below has its own.
beforeEach(() => vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '1'))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  limits.lanes = 64
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const TIMEOUT = 30_000
const BOTS = ['bot-1', 'bot-2', 'bot-3']
const ANSWER_MS = 10_000
const TEAMMATES = ['ann', 'bob', 'cat']

const sharesOf = (host: ShareHost, accountId: string): TestShare[] =>
  host.shares.filter((share) => share.accountId === accountId)

const liveAll = (opened: readonly OpenedShare[]) => Promise.all(opened.map(({ live }) => live))

/** Ann's shares on their real control connections, the first one carrying the link. */
async function connectAll(host: ShareHost) {
  const desktop = teammateDesktop(host, cleanups)
  const shares = sharesOf(host, 'ann').map((share) => desktop.shareLink(share).connect())
  for (const { control } of shares) {
    expect(await control.request('status.get', undefined, ANSWER_MS)).toMatchObject({ ok: true })
  }
  await vi.waitFor(() => expect(host.openLinks()).toBe(1))
  return shares
}

async function call(opened: OpenedShare, method: string, params?: unknown): Promise<unknown> {
  const id = `call-${Math.random()}`
  opened.channel!.sendText(JSON.stringify({ id, deviceToken: '', method, params }))
  return vi.waitFor(() => {
    const answer = opened.answers().find((text) => text.includes(id))
    expect(answer).toBeDefined()
    return JSON.parse(answer!)
  })
}

describe('agents shared from one computer', () => {
  it(
    'three teammates with three agents each hold three links, so the owner’s own devices have room',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: TEAMMATES,
        capacity: 8
      })
      const opened = TEAMMATES.flatMap((accountId) => {
        const desktop = teammateDesktop(host, cleanups)
        return sharesOf(host, accountId).map((share) => desktop.shareLink(share).open())
      })
      expect(await liveAll(opened)).toEqual(Array(9).fill(true))
      await vi.waitFor(() => expect(host.openLinks()).toBe(3))
      expect(host.dials.filter(({ code }) => code !== null)).toEqual([])
      expect(host.peakLinks()).toBeLessThanOrEqual(6)
      for (const share of opened) {
        expect(await call(share, 'status.get')).toMatchObject({ ok: true })
      }
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )

  it(
    'one teammate setting up all its shares at once never holds more than the link and one more',
    async () => {
      const peaks: number[] = []
      for (let round = 0; round < 12; round += 1) {
        const host = await startShareHostBehindCappedCell(cleanups, {
          bots: BOTS,
          accounts: ['ann'],
          capacity: 8
        })
        const desktop = teammateDesktop(host, cleanups)
        const opened = sharesOf(host, 'ann').map((share) => desktop.shareLink(share).open())
        expect(await liveAll(opened)).toEqual([true, true, true])
        peaks.push(host.peakLinks())
      }
      expect(peaks).toEqual(Array(12).fill(2))
    },
    // Twelve real hosts and cells, a few dials each over loopback.
    TIMEOUT
  )

  it(
    'unsharing one agent ends that share alone, also when the others ride its link',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann'],
        capacity: 8
      })
      const desktop = teammateDesktop(host, cleanups)
      const shares = sharesOf(host, 'ann').map((share) => desktop.shareLink(share))
      const [carrier, second, third] = shares.map((share) => share.open())
      expect(await liveAll([carrier!, second!, third!])).toEqual([true, true, true])

      await host.revoke('bot-2', 'ann')
      await vi.waitFor(() => expect(second!.closed()).not.toBeNull())
      expect(await call(third!, 'status.get')).toMatchObject({ ok: true })
      expect(await call(carrier!, 'status.get')).toMatchObject({ ok: true })
      // Refused on a lane, then on a link of its own: the live shares' link lends it nothing.
      expect(await shares[1]!.open().live).not.toBe(true)
      expect(carrier!.closed()).toBeNull()

      await host.revoke('bot-1', 'ann')
      await vi.waitFor(() => expect(third!.closed()).not.toBeNull())
      const again = shares[2]!.open()
      expect(await again.live).toBe(true)
      expect(await call(again, 'status.get')).toMatchObject({ ok: true })
      expect(await shares[0]!.open().live).not.toBe(true)
      expect(again.closed()).toBeNull()
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )

  it(
    'a lane refuses another teammate’s share, and a key that isn’t the share’s own',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann', 'bob'],
        capacity: 8
      })
      const desktop = teammateDesktop(host, cleanups)
      const [ann, annSecond, annThird] = sharesOf(host, 'ann')
      const [bob] = sharesOf(host, 'bob')
      const link = desktop.shareLink(ann!).open()
      expect(await link.live).toBe(true)
      const asked = vi.spyOn(host.server.getBotShareDevices()!, 'lookupDeviceKey')
      // Room for that link alone, so only a lane of it could let another share in.
      host.cellState.capacity = 1
      expect(await desktop.shareLink(bob!).open().live).toBe(4429)
      expect(await desktop.shareLink(annSecond!, annThird!).open().live).not.toBe(true)
      expect(asked.mock.calls.flat()).toEqual(
        expect.arrayContaining([bob!.deviceId, annThird!.deviceId])
      )
      expect(await call(link, 'status.get')).toMatchObject({ ok: true })
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )

  it(
    'when the computer goes away and comes back, its shares dial once between them each time',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann'],
        capacity: 8
      })
      const desktop = teammateDesktop(host, cleanups)
      const shares = sharesOf(host, 'ann').map((share) => desktop.shareLink(share))
      const first = shares.map((share) => share.open())
      expect(await liveAll(first)).toEqual([true, true, true])

      host.cellState.hostOffline = true
      host.cell.cut()
      await vi.waitFor(() => expect(first.map(({ closed }) => closed())).not.toContain(null))
      const before = host.dials.length
      const away = shares.map((share) => share.open())
      expect(await liveAll(away)).toEqual([4404, 4404, 4404])
      expect(host.dials.slice(before).map(({ code }) => code)).toEqual([4404])

      host.cellState.hostOffline = false
      shares.forEach((share) => share.memory.clearHold())
      const back = shares.map((share) => share.open())
      expect(await liveAll(back)).toEqual([true, true, true])
      expect(host.dials.slice(before).map(({ code }) => code)).toEqual([4404, null])
      expect(host.openLinks()).toBe(1)
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )

  it(
    'a share the computer has no lane for takes a link of its own, and waits alone when refused one',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann'],
        capacity: 8
      })
      const desktop = teammateDesktop(host, cleanups)
      const [first, second, third] = sharesOf(host, 'ann').map((share) => desktop.shareLink(share))
      const link = first!.open()
      const lane = third!.open()
      expect(await liveAll([link, lane])).toEqual([true, true])
      limits.lanes = 1
      const apart = second!.open()
      expect(await apart.live).toBe(true)
      await vi.waitFor(() => expect(host.openLinks()).toBe(2))

      apart.channel!.close()
      await vi.waitFor(() => expect(host.openLinks()).toBe(1))
      host.cellState.capacity = 1
      expect(await second!.open().live).toBe(4429)
      expect(second!.memory.hostFull.remainingMs()).toBeGreaterThan(0)
      expect(third!.memory.hostFull.remainingMs()).toBe(0)
      expect(await call(link, 'status.get')).toMatchObject({ ok: true })
      expect(await call(lane, 'status.get')).toMatchObject({ ok: true })
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )

  it(
    'a computer without lanes, or whose owner’s switch is off, gets a link per share, as before',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann'],
        capacity: 8
      })
      vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '0')
      const desktop = teammateDesktop(host, cleanups)
      const opened = sharesOf(host, 'ann').map((share) => desktop.shareLink(share).open())
      expect(await liveAll(opened)).toEqual([true, true, true])
      expect(host.openLinks()).toBe(3)
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )

  it(
    'when the share that carries the link overflows it, the others are live again at once',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann'],
        capacity: 8
      })
      const shares = await connectAll(host)
      expect(host.openLinks()).toBe(1)

      const hostCloses = vi.spyOn(WebSocket.prototype, 'close')
      const stream = await shares[0]!.control.subscribe(
        'runtime.clientEvents.subscribe',
        undefined,
        ANSWER_MS,
        { onResponse: () => {}, onError: () => stream.close() }
      )
      // The others drop with it; each connection dials again by itself.
      await vi.waitFor(
        () => expect(shares.map(({ state }) => state.signIns)).toEqual([2, 2, 2]),
        5_000
      )
      expect(hostCloses.mock.calls.filter(([code]) => code === 1013)).toHaveLength(1)
      expect(shares.map(({ state }) => state.closes.length)).toEqual([1, 1, 1])
      for (const { control } of shares) {
        expect(await control.request('status.get', undefined, ANSWER_MS)).toMatchObject({
          ok: true
        })
      }
      expect(host.openLinks()).toBe(1)
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )

  it(
    'when the owner’s switch goes off, each share on a lane moves to a link of its own',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann'],
        capacity: 8
      })
      const shares = await connectAll(host)
      expect(host.openLinks()).toBe(1)

      vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '0')
      // Orca Cloud's answer changed: whoever follows a flag reads it again.
      initializeActiveTeamProfile('/orca-lanes-off', createDefaultLocalOrcaProfile(1))
      await vi.waitFor(() => expect(host.openLinks()).toBe(3), 5_000)
      await vi.waitFor(
        () => expect(shares.map(({ state }) => state.signIns)).toEqual([1, 2, 2]),
        5_000
      )
      for (const { control } of shares) {
        expect(await control.request('status.get', undefined, ANSWER_MS)).toMatchObject({
          ok: true
        })
      }
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )
})

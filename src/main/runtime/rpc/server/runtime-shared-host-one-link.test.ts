// Agents shared from one computer, over the real Relay path with a stand-in cell that admits only so
// many connections: each teammate's Orca holds one link, on which every share still signs in alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import { SHARED_HOST_ONE_LINK_TEST_SWITCH } from '../../../bots/team-share/shared-host-one-link-switch'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import { SharedHostLinks } from '../../../../shared/remote-runtime/control/shared-host-links'
import type { AuthenticatedRuntimeChannel } from '../../../../shared/remote-runtime/control/remote-runtime-authenticated-channel'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import { NODE_RELAY_CLIENT_PLATFORM } from '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import type { SharedHostLinkEntry } from '../../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import {
  relayControlChannelOpener,
  relayDialing
} from '../../../ipc/runtime-environments/connections/runtime-environment-relay-link'
import {
  startShareHostBehindCappedCell,
  type TestShare
} from '../testing/share-host-behind-capped-cell.test-fixtures'

withTeamSharingOn()
// The owner's half of the switch; each desktop below has its own.
beforeEach(() => vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '1'))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const TIMEOUT = 30_000
const BOTS = ['bot-1', 'bot-2', 'bot-3']
const TEAMMATES = ['ann', 'bob', 'cat']

type Host = Awaited<ReturnType<typeof startShareHostBehindCappedCell>>
type Opened = {
  live: Promise<true | number | string>
  channel: AuthenticatedRuntimeChannel | null
  closed: () => number | string | null
  answers: () => string[]
}

/** One teammate's Orca: its shares of the host, each opened as its own control connection would. */
function teammateDesktop(host: Host) {
  const links = new SharedHostLinks({ on: () => true })
  const platform = {
    ...NODE_RELAY_CLIENT_PLATFORM,
    createSocket: (
      url: string,
      events: Parameters<typeof NODE_RELAY_CLIENT_PLATFORM.createSocket>[1]
    ) =>
      NODE_RELAY_CLIENT_PLATFORM.createSocket(url.replace(/^wss:\/\/[^/]+/, host.cell.url), events)
  }
  const shareLink = (share: TestShare, signAs: TestShare = share) => {
    const offer = {
      v: 1 as const,
      relay: { ...host.relay, inviteToken: share.inviteToken, inviteExpiresAt: 4_102_444_800_000 },
      hostPublicKeyB64: host.hostPublicKeyB64,
      deviceId: share.deviceId,
      botId: share.botId
    }
    let entry: SharedHostLinkEntry = { offer }
    const connection: PairedRuntimeConnection = {
      endpoint: runtimeRelayEndpoint(offer.relay),
      hostPublicKeyB64: host.hostPublicKeyB64,
      pairedDeviceId: signAs.deviceId,
      credential: {
        kind: 'device-key',
        deviceId: signAs.deviceId,
        sign: async (message) => nacl.sign.detached(message, share.key.secretKey)
      }
    }
    const store = { entry: () => entry, save: (next: SharedHostLinkEntry) => void (entry = next) }
    const { memory, member } = relayDialing(connection, store, platform, links)
    const opener = relayControlChannelOpener(
      connection,
      () => true,
      memory,
      platform,
      store,
      member
    )!([])
    const open = (): Opened => {
      let closed: number | string | null = null
      const answers: string[] = []
      let settle: (value: true | number | string) => void = () => {}
      const live = new Promise<true | number | string>((resolve) => (settle = resolve))
      const opened = opener({
        onTransportOpen: () => {},
        onAuthenticating: () => {},
        onAuthenticated: () => settle(true),
        onText: (text) => void answers.push(text),
        onBinary: () => {},
        onAnswer: () => {},
        onClosed: (error, _reason, close) => {
          closed = close?.code ?? error.closeCode ?? error.code
          settle(closed)
        }
      })
      if (!opened.ok) {
        return {
          live: Promise.resolve(opened.error.code),
          channel: null,
          closed: () => opened.error.code,
          answers: () => []
        }
      }
      cleanups.push(() => opened.channel.close())
      return { live, channel: opened.channel, closed: () => closed, answers: () => answers }
    }
    return { open, memory }
  }
  return { shareLink }
}

const sharesOf = (host: Host, accountId: string): TestShare[] =>
  host.shares.filter((share) => share.accountId === accountId)

const liveAll = (opened: readonly Opened[]) => Promise.all(opened.map(({ live }) => live))

async function call(opened: Opened, method: string, params?: unknown): Promise<unknown> {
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
        const desktop = teammateDesktop(host)
        return sharesOf(host, accountId).map((share) => desktop.shareLink(share).open())
      })
      expect(await liveAll(opened)).toEqual(Array(9).fill(true))
      await vi.waitFor(() => expect(host.openLinks()).toBe(3))
      expect(host.dials.filter(({ code }) => code !== null)).toEqual([])
      for (const share of opened) {
        expect(await call(share, 'status.get')).toMatchObject({ ok: true })
      }
    },
    // A real host and cell: each case waits on a few dials over loopback.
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
      const desktop = teammateDesktop(host)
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
      const desktop = teammateDesktop(host)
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
      const desktop = teammateDesktop(host)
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
      const desktop = teammateDesktop(host)
      const [first, second, third] = sharesOf(host, 'ann').map((share) => desktop.shareLink(share))
      const link = first!.open()
      const lane = third!.open()
      expect(await liveAll([link, lane])).toEqual([true, true])
      // Answers a lane as it does one past the limit.
      vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '0')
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
      const desktop = teammateDesktop(host)
      const opened = sharesOf(host, 'ann').map((share) => desktop.shareLink(share).open())
      expect(await liveAll(opened)).toEqual([true, true, true])
      expect(host.openLinks()).toBe(3)
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )
})

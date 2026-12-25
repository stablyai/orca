// What a share that rides another's link goes through there: its link failing as it joins, its own
// credential ageing, and its removal. Real host behind the stand-in cell, the teammate's real channels.
import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import type * as RelayPlatformModule from '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import type { RelayClientPlatform } from '../../../../shared/remote-runtime/relay/client/relay-client-platform'
import type { SharedHostLinkEntry } from '../../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import { SHARED_HOST_ONE_LINK_TEST_SWITCH } from '../../../bots/team-share/shared-host-one-link-switch'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import { startShareHostBehindCappedCell } from '../testing/share-host-behind-capped-cell.test-fixtures'
import type { OpenedShare } from '../testing/teammate-desktop.test-fixtures'

const wire = vi.hoisted(() => ({ stalled: false }))
vi.mock(
  '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform',
  async (original) => {
    const { NODE_RELAY_CLIENT_PLATFORM } = await original<typeof RelayPlatformModule>()
    const createSocket: RelayClientPlatform['createSocket'] = (...args) => {
      const socket = NODE_RELAY_CLIENT_PLATFORM.createSocket(...args)
      return {
        OPEN: socket.OPEN,
        get readyState() {
          return socket.readyState
        },
        get bufferedAmount() {
          // Past the 8 MiB at which the queue stops handing frames to the socket.
          return wire.stalled ? 9 * 1024 * 1024 : socket.bufferedAmount
        },
        send: (frame) => socket.send(frame),
        close: () => socket.close()
      }
    }
    return { NODE_RELAY_CLIENT_PLATFORM: { ...NODE_RELAY_CLIENT_PLATFORM, createSocket } }
  }
)

const { NODE_RELAY_CLIENT_PLATFORM } =
  await import('../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform')
const { relayRuntimeChannelOpener } =
  await import('../../../../shared/remote-runtime/control/remote-runtime-relay-authenticated-channel')
const { teammateDesktop } = await import('../testing/teammate-desktop.test-fixtures')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const TIMEOUT = 30_000

withTeamSharingOn()
beforeEach(() => vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '1'))
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  wire.stalled = false
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.unstubAllEnvs()
})

/** Ann's three shares, each with a credential of its own, on one link that the first one carries. */
async function threeOnOneLink() {
  const host = await startShareHostBehindCappedCell(cleanups, {
    bots: ['bot-1', 'bot-2', 'bot-3'],
    accounts: ['ann'],
    capacity: 8
  })
  const desktop = teammateDesktop(host, cleanups)
  const shares = host.shares.map((share) => desktop.shareLink(share))
  const opened = shares.map((share) => share.open())
  expect(await Promise.all(opened.map(({ live }) => live))).toEqual([true, true, true])
  await vi.waitFor(() => expect(host.openLinks()).toBe(1))
  return { host, shares, opened }
}

/** Lets the real sockets work, no simulated time passing, until `done`. */
async function networkUntil(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200 || (turn < 20_000 && !done()); turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  expect(done()).toBe(true)
}

it(
  'a share that joins a link just as its queue is full hears it fail, and so does everyone on it',
  async () => {
    const { shares, opened } = await threeOnOneLink()
    opened[2]!.channel!.close()

    wire.stalled = true
    // As many frames as the queue holds: the one that opens the lane is too many.
    for (let index = 0; index < 4_096; index += 1) {
      expect(opened[0]!.channel!.sendBinary(new Uint8Array(1))).toBe(true)
    }
    const joining = shares[2]!.open()
    expect(await joining.live).not.toBe(true)
    expect(joining.closed()).not.toBeNull()
    expect(opened.slice(0, 2).map(({ closed }) => closed())).not.toContain(null)

    wire.stalled = false
    const back = shares.map((share) => share.open())
    expect(await Promise.all(back.map(({ live }) => live))).toEqual([true, true, true])
  },
  // A real host and cell: a few dials over loopback.
  TIMEOUT
)

it(
  'shares riding a link for days renew their credentials, one beside the link at a time',
  async () => {
    const { host, shares, opened } = await threeOnOneLink()
    opened.slice(1).forEach(({ channel }) => channel!.close())
    // From here only the waits are simulated: the sockets are real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const riders = shares.slice(1)
    riders.forEach((share) => share.ageCredential(10 * DAY - 1.5 * HOUR))
    const lanes: OpenedShare[] = riders.map((share) => share.open())
    let live = 0
    lanes.forEach((lane) => void lane.live.then(() => (live += 1)))
    await networkUntil(() => live === 2)

    const dials = host.dials.length
    await vi.advanceTimersByTimeAsync(2 * HOUR - 1_000)
    await networkUntil(() => host.dials.length === dials)
    await vi.advanceTimersByTimeAsync(1_000)
    const devices = host.shares.slice(1).map(({ deviceId }) => deviceId)
    await networkUntil(() => devices.every((id) => host.renewedFor.includes(id)))
    await networkUntil(() => host.openLinks() === 1)
    expect(host.dials.length).toBe(dials + 2)
    expect(host.peakLinks()).toBe(2)
    expect(lanes.map(({ closed }) => closed())).toEqual([null, null])
    expect(riders.map((share) => share.entry().resume?.renewedAt)).toEqual([Date.now(), Date.now()])

    // Next due in 10 days.
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    await networkUntil(() => host.dials.length === dials + 2)
  },
  // A real host and cell: a few dials over loopback.
  TIMEOUT
)

it.each([
  ['says so once a credential is kept', false, 1],
  ['does not say so for a share removed while it signs in', true, 0]
])(
  'a dial %s',
  async (_name, removed, times) => {
    const host = await startShareHostBehindCappedCell(cleanups, {
      bots: ['bot-1'],
      accounts: ['ann'],
      capacity: 8
    })
    const share = host.shares[0]!
    const offer = {
      relay: { ...host.relay, inviteToken: share.inviteToken, inviteExpiresAt: 4_102_444_800_000 },
      hostPublicKeyB64: host.hostPublicKeyB64,
      deviceId: share.deviceId
    }
    let entry: SharedHostLinkEntry | undefined = { offer }
    let kept = 0
    const signedIn = Promise.withResolvers<void>()
    const opened = relayRuntimeChannelOpener(
      {
        endpoint: 'orca-relay:test',
        hostPublicKeyB64: host.hostPublicKeyB64,
        pairedDeviceId: share.deviceId,
        credential: {
          kind: 'device-key',
          deviceId: share.deviceId,
          sign: async (message) => nacl.sign.detached(message, share.key.secretKey)
        }
      },
      {
        platform: {
          ...NODE_RELAY_CLIENT_PLATFORM,
          createSocket: (url, events) =>
            NODE_RELAY_CLIENT_PLATFORM.createSocket(
              url.replace(/^wss:\/\/[^/]+/, host.cell.url),
              events
            )
        },
        store: { entry: () => entry, save: (next) => void (entry = next) },
        clientCapabilities: [],
        randomBytes: (length) => new Uint8Array(randomBytes(length)),
        newId: randomUUID
      }
    )({
      onTransportOpen: () => {},
      onAuthenticating: () => {
        entry = removed ? undefined : entry
      },
      onAuthenticated: signedIn.resolve,
      onText: () => {},
      onBinary: () => {},
      onAnswer: () => {},
      onCredentialKept: () => void (kept += 1),
      onClosed: (error) => signedIn.reject(error)
    })
    cleanups.push(() => void (opened.ok && opened.channel.close()))
    await signedIn.promise
    expect(kept).toBe(times)
  },
  // A real host and cell: one dial over loopback.
  TIMEOUT
)

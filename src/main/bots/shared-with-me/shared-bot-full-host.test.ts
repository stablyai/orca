// A share's real link, control connection and Relay dial against a cell that refuses every dial for
// want of room, on a simulated clock: how often the computer is dialed, and what the share says.
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import type * as RelayPlatformModule from '../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import type { RelayClientPlatform } from '../../../shared/remote-runtime/relay/client/relay-client-platform'
import type { SharedHostLinkEntry } from '../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import { setSharedHosts } from '../../../shared/remote-runtime/pairing/shared-host-keys'

const cell = vi.hoisted(() => ({ dials: 0 }))

vi.mock(
  '../../../shared/remote-runtime/relay/client/node/node-relay-client-platform',
  async (original) => {
    const { NODE_RELAY_CLIENT_PLATFORM } = await original<typeof RelayPlatformModule>()
    const createSocket: RelayClientPlatform['createSocket'] = (_url, events) => {
      cell.dials += 1
      setTimeout(events.onOpen, 20)
      return {
        OPEN: 1,
        readyState: 1,
        bufferedAmount: 0,
        close: () => {},
        send: () =>
          void setTimeout(() => {
            events.onMessage(JSON.stringify({ type: 'relay-hello', ok: false, code: 4429 }))
            events.onClose(4429, 'relay connection rejected')
          }, 40)
      }
    }
    return { NODE_RELAY_CLIENT_PLATFORM: { ...NODE_RELAY_CLIENT_PLATFORM, createSocket } }
  }
)

const { sharedBotHostLink } = await import('./shared-bot-host-link')

const SECOND = 1_000
const MINUTE = 60 * SECOND
const RELAY = { cellUrl: 'https://cell.test', relayHostId: 'AbCdEf0123_-xyZ9' }
let entry: SharedHostLinkEntry
let link: ReturnType<typeof sharedBotHostLink>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  // Half of the jitter's range: each wait is exactly its nominal length.
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  cell.dials = 0
  const key = nacl.sign.keyPair()
  const offer = {
    v: 1 as const,
    // Expired, so only the kept credential is dialed.
    relay: {
      v: 1 as const,
      directorUrl: 'https://relay.test',
      assignmentEpoch: 1,
      ...RELAY,
      inviteToken: 'A'.repeat(43),
      inviteExpiresAt: 1,
      e2eeFraming: 2 as const
    },
    hostPublicKeyB64: Buffer.from(nacl.box.keyPair().publicKey).toString('base64'),
    deviceId: 'device-1',
    botId: 'bot-1'
  }
  entry = { offer, resume: { token: 'token', hash: 'hash', version: 1, relay: RELAY } }
  const host = {
    name: 'bot',
    offer,
    credential: {
      kind: 'device-key' as const,
      deviceId: 'device-1',
      sign: async (message: Uint8Array) => nacl.sign.detached(message, key.secretKey)
    },
    relay: { entry: () => entry, save: (next: SharedHostLinkEntry) => void (entry = next) }
  }
  setSharedHosts({
    host: () => host,
    environmentIds: () => ['env-1'],
    keptEnvironmentIds: () => ['env-1'],
    ready: () => Promise.resolve()
  })
  link = sharedBotHostLink({
    environmentId: 'env-1',
    hasCredential: () => entry.resume !== undefined,
    onLinkChanged: () => {}
  })
})

afterEach(() => {
  link.close()
  setSharedHosts(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** `each` runs every 30 s, as the share list's read does. */
async function pass(ms: number, each: () => void = () => {}): Promise<number> {
  const before = cell.dials
  for (let left = ms; left > 0; left -= 30 * SECOND) {
    each()
    await vi.advanceTimersByTimeAsync(Math.min(left, 30 * SECOND))
  }
  return cell.dials - before
}

it('is dialed on its own growing wait, though each list read asks for it and calls it off', async () => {
  const listRead = (): void => {
    link.noteHostOnline(false)
    void link.connect()
  }
  // At about 0, 5, 15, 35, 75, 155 and 315 s, then every 300 s.
  expect(await pass(10 * MINUTE, listRead)).toBe(7)
  expect(link.hostFull()).toBe(false)
  expect(await pass(60 * MINUTE, listRead)).toBe(12)
})

it('says so from the second refusal in a row, and not once its credential is gone', async () => {
  void link.connect()
  await pass(SECOND)
  expect([cell.dials, link.hostFull()]).toEqual([1, false])
  await pass(10 * SECOND)
  expect([cell.dials, link.hostFull()]).toEqual([2, true])
  // Another answer, or the user, dropped it while the share waited: no dial says so.
  entry = { offer: entry.offer }
  expect(link.hostFull()).toBe(false)
  expect(await link.connect()).toBe('unpaired')
  expect(cell.dials).toBe(2)
})

it.each([
  ['1 s after a refusal, is dialed 2 s after that refusal', 1, 0.5, 1.5],
  ['3 s after a refusal, is dialed at once', 3, 0, 0.5]
])('opened %s', async (_name, openedAfterS, notYetS, byThenS) => {
  void link.connect()
  // Just refused a sixth time: about 0, 5, 15, 35, 75 and 155 s, and 60 ms for each answer.
  expect(await pass(155 * SECOND + 360)).toBe(6)
  await pass(openedAfterS * SECOND)
  link.dialHeldNow()
  expect(await pass(notYetS * SECOND)).toBe(0)
  expect(await pass((byThenS - notYetS) * SECOND)).toBe(1)
  // The wait goes on growing from there.
  expect(await pass(4 * MINUTE)).toBe(0)
})

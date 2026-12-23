// Agents shared from one computer, each on the app's own connection for it: when one share gets their
// link back, the others go live on it without waiting out retries of their own.
import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import type * as RelayPlatformModule from '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import { LinkGroup } from '../../../../shared/remote-runtime/control/shared-host-link-group'
import type { RelayClientPlatform } from '../../../../shared/remote-runtime/relay/client/relay-client-platform'
import type { SharedHostLinkEntry } from '../../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import { setSharedHosts } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { SHARED_HOST_ONE_LINK_TEST_SWITCH } from '../../../bots/team-share/shared-host-one-link-switch'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { startShareHostBehindCappedCell } from '../testing/share-host-behind-capped-cell.test-fixtures'

const cell = vi.hoisted(() => ({ url: '' }))
vi.mock(
  '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform',
  async (original) => {
    const { NODE_RELAY_CLIENT_PLATFORM } = await original<typeof RelayPlatformModule>()
    const createSocket: RelayClientPlatform['createSocket'] = (url, events) =>
      NODE_RELAY_CLIENT_PLATFORM.createSocket(url.replace(/^wss:\/\/[^/]+/, cell.url), events)
    return { NODE_RELAY_CLIENT_PLATFORM: { ...NODE_RELAY_CLIENT_PLATFORM, createSocket } }
  }
)

const { sharedHostFull } =
  await import('../../../ipc/runtime-environments/connections/runtime-environment-relay-link')
const { sharedBotHostLink } = await import('../../../bots/shared-with-me/shared-bot-host-link')

withTeamSharingOn()
beforeEach(() => vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '1'))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function sharesOfOneComputer() {
  const host = await startShareHostBehindCappedCell(cleanups, {
    bots: ['bot-1', 'bot-2', 'bot-3', 'bot-4'],
    accounts: ['ann'],
    capacity: 8
  })
  cell.url = host.cell.url
  const hosts = new Map(
    host.shares.map((share) => {
      const offer = {
        v: 1 as const,
        relay: {
          ...host.relay,
          inviteToken: share.inviteToken,
          inviteExpiresAt: 4_102_444_800_000
        },
        hostPublicKeyB64: host.hostPublicKeyB64,
        deviceId: share.deviceId,
        botId: share.botId
      }
      let entry: SharedHostLinkEntry = { offer }
      const credential = {
        kind: 'device-key' as const,
        deviceId: share.deviceId,
        sign: async (message: Uint8Array) => nacl.sign.detached(message, share.key.secretKey)
      }
      const relay = {
        entry: () => entry,
        save: (next: SharedHostLinkEntry) => void (entry = next)
      }
      return [share.shareId, { name: share.botId, offer, credential, relay }] as const
    })
  )
  const ids = Array.from(hosts.keys())
  setSharedHosts({
    host: (id) => hosts.get(id) ?? null,
    environmentIds: () => ids,
    keptEnvironmentIds: () => ids,
    ready: () => Promise.resolve()
  })
  cleanups.push(() => setSharedHosts(null))
  const links = ids.map((environmentId) =>
    sharedBotHostLink({ environmentId, hasCredential: () => true, onLinkChanged: () => {} })
  )
  cleanups.push(() => links.forEach((link) => link.close()))
  return { host, ids, links }
}

it(
  'once one share is let in again, the others are live on its link at once, for no dial of their own',
  async () => {
    // The longest of the jitter: a refused share waits over 6 s by itself.
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const now = Date.now.bind(Date)
    const clock = { aheadMs: 0 }
    // Before the links are made: they keep the clock they start with.
    vi.spyOn(Date, 'now').mockImplementation(() => now() + clock.aheadMs)
    const { host, ids, links } = await sharesOfOneComputer()
    const states = () => links.map((link) => link.current())
    expect(await Promise.all(links.map((link) => link.connect()))).toEqual(Array(4).fill('live'))
    await vi.waitFor(() => expect(host.openLinks()).toBe(1))

    host.cellState.capacity = 0
    const before = host.dials.length
    host.cell.cut()
    // Heard by the shares, not only sent by the cell.
    await vi.waitFor(() => expect(sharedHostFull(ids[1]!).heldMs).toBeGreaterThan(0), 3_000)
    await vi.waitFor(() => expect(states()).toEqual(Array(4).fill('offline')))

    markRuntimeEnvironmentManuallyDisconnected(ids[0]!)
    cleanups.push(() => clearRuntimeEnvironmentManualDisconnect(ids[0]!))
    host.cellState.capacity = 8
    // Past the 2 s when a refusal is too fresh to dial again.
    clock.aheadMs = 3_000
    links[1]!.dialHeldNow()
    // All but the one its user disconnected.
    await vi.waitFor(() => expect(states()).toEqual(['offline', 'live', 'live', 'live']), 2_000)
    expect(host.dials.slice(before).map(({ code }) => code)).toEqual([4429, null])
    expect(host.openLinks()).toBe(1)

    const forgets = vi.spyOn(LinkGroup.prototype, 'noteClosedForGood')
    links[0]!.close()
    expect(forgets.mock.calls.map(([{ args }]) => args.connection.pairedDeviceId)).toEqual([
      host.shares[0]!.deviceId
    ])
  },
  // A real host and cell: a few dials over loopback.
  30_000
)

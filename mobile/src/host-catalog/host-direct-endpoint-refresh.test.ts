import { describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value))
  }
}))
// The full host store pulls in React Native; the follower only reads its settled-list cache.
vi.mock('./host-store', () => ({ peekHosts: () => undefined }))

import { directEndpointCandidates } from './host-direct-endpoint-refresh'
import * as hostActions from './host-action'
import { createHostDirectEndpointFollower } from '../transport/connection/host-direct-endpoint-follower'
import {
  createStableLogicalRpcClient,
  type StableLogicalRpcClient
} from '../transport/connection/stable-logical-rpc-client'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  adoptHostDirectEndpoint,
  markHostDirectEndpointListed
} from './host-direct-endpoint-persistence'
import { loadStoredHostProfiles, writeStoredHostProfiles } from './host-metadata-store'

const LAN = 'ws://192.168.1.5:6768'
const MOVED_LAN = 'ws://192.168.1.9:6768'
const TAILNET = 'ws://100.101.1.2:6768'

describe('following a desktop direct endpoint', () => {
  it('offers only same-kind replacements for an address the desktop no longer lists', () => {
    const host = { endpoint: LAN, directEndpointOrigin: 'host' as const }
    expect(directEndpointCandidates(host, [TAILNET, MOVED_LAN, MOVED_LAN])).toEqual([MOVED_LAN])
    // A VPN or second NIC listed first must not win over the address in the old subnet.
    expect(directEndpointCandidates(host, ['ws://10.8.0.5:6768', MOVED_LAN])).toEqual([
      MOVED_LAN,
      'ws://10.8.0.5:6768'
    ])
    // Still listed: keep it even though the desktop now prefers Tailscale.
    expect(directEndpointCandidates(host, [TAILNET, LAN])).toEqual([])
    // Tailscale gone for a moment must not move a tailnet row onto LAN.
    expect(
      directEndpointCandidates({ endpoint: TAILNET, directEndpointOrigin: 'host' }, [LAN])
    ).toEqual([])
    // Unknown origin may be a tunnel or a pre-upgrade custom address.
    expect(directEndpointCandidates({ endpoint: LAN }, [MOVED_LAN])).toEqual([])
  })

  it('saves only over a desktop-owned endpoint, never one typed in Edit Host', async () => {
    await writeStoredHostProfiles([
      { id: 'h1', name: 'Desk', endpoint: LAN, publicKeyB64: 'pk', lastConnected: 1 }
    ])
    expect(await markHostDirectEndpointListed('h1', [TAILNET, LAN])).toEqual({
      endpoint: LAN,
      directEndpointOrigin: 'host'
    })
    expect(await adoptHostDirectEndpoint('h1', LAN, MOVED_LAN)).toEqual({
      endpoint: MOVED_LAN,
      directEndpointOrigin: 'host'
    })

    // Edit Host saved the very value the desktop moved it to: it is the user's from now on.
    await writeStoredHostProfiles([
      {
        id: 'h1',
        name: 'Desk',
        endpoint: MOVED_LAN,
        directEndpointOrigin: 'manual',
        publicKeyB64: 'pk',
        lastConnected: 1
      }
    ])
    await adoptHostDirectEndpoint('h1', MOVED_LAN, 'ws://192.168.1.20:6768')
    await markHostDirectEndpointListed('h1', [MOVED_LAN])
    expect(await loadStoredHostProfiles()).toEqual([
      expect.objectContaining({ endpoint: MOVED_LAN, directEndpointOrigin: 'manual' })
    ])
  })
})

describe('switching between LAN and Tailscale without re-pairing', () => {
  const savedRow = async (endpoint: string): Promise<void> => {
    await writeStoredHostProfiles([
      {
        id: 'h1',
        name: 'Desk',
        endpoint,
        directEndpointOrigin: 'host',
        publicKeyB64: 'pk',
        lastConnected: 1
      }
    ])
  }

  function follow(args: {
    saved: string
    unlisted?: boolean
    answering: ReadonlySet<string>
    onRelay: () => boolean
    now?: () => number
  }) {
    const host = createFakeRpcClient()
    const dialed: string[] = []
    const settle: (() => void)[] = []
    const follower = createHostDirectEndpointFollower({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the follower only reads state and sends requests.
      client: host as unknown as StableLogicalRpcClient,
      hostId: 'h1',
      saved: { endpoint: args.saved, directEndpointOrigin: args.unlisted ? undefined : 'host' },
      openDirect: (endpoint) => {
        dialed.push(endpoint)
        const direct = createFakeRpcClient({ getState: () => 'connecting' })
        settle.push(() =>
          direct.pushState(args.answering.has(endpoint) ? 'connected' : 'disconnected')
        )
        return direct
      },
      isForeground: () => true,
      onRelay: args.onRelay,
      now: args.now ?? (() => 1_000)
    })
    const answer = async (read: number, endpoints: readonly string[]): Promise<void> => {
      await vi.waitFor(() => expect(host.requests).toHaveLength(read))
      host.requests[read - 1]!.resolve({
        id: String(read),
        ok: true,
        result: { v: 1, endpoints }
      })
    }
    // Each dial settles when the test says so, so a path change can land mid-dial.
    const settleDial = async (count: number): Promise<void> => {
      await vi.waitFor(() => expect(settle).toHaveLength(count))
      settle[count - 1]!()
    }
    return { follower, dialed, answer, settleDial, reads: () => host.requests.length }
  }

  it('lets an observer follow a verified move without overwriting the front app’s address', async () => {
    await savedRow(LAN)
    const observer = vi.spyOn(hostActions, 'isHostCatalogObserver').mockReturnValue(true)
    const { follower, answer, settleDial } = follow({
      saved: LAN,
      unlisted: true,
      answering: new Set([TAILNET]),
      onRelay: () => true
    })
    try {
      follower.onConnected()
      await answer(1, [LAN, TAILNET])
      await settleDial(1)
      await settleDial(2)
      await vi.waitFor(() => expect(follower.directEndpoint()).toBe(TAILNET))
      expect((await loadStoredHostProfiles())?.[0]?.endpoint).toBe(LAN)
    } finally {
      follower.stop()
      observer.mockRestore()
    }
  })

  it('moves a direct-only observer onto the verified connection for subsequent reconnects', async () => {
    await savedRow(LAN)
    const observer = vi.spyOn(hostActions, 'isHostCatalogObserver').mockReturnValue(true)
    const original = createFakeRpcClient()
    const replacement = createFakeRpcClient()
    const client = createStableLogicalRpcClient(original, 'lan')
    const follower = createHostDirectEndpointFollower({
      client,
      hostId: 'h1',
      saved: { endpoint: LAN, directEndpointOrigin: 'host' },
      openDirect: (endpoint) => {
        if (endpoint !== MOVED_LAN) {
          throw new Error('Only the new address is reachable')
        }
        return replacement
      },
      directOnly: true,
      isForeground: () => true,
      onRelay: () => false,
      now: Date.now
    })
    try {
      follower.onConnected()
      await vi.waitFor(() => expect(original.requests).toHaveLength(1))
      original.requests[0]!.resolve({
        id: '1',
        ok: true,
        result: { v: 1, endpoints: [MOVED_LAN] }
      })
      await vi.waitFor(() => expect(follower.directEndpoint()).toBe(MOVED_LAN))
      expect(client.getGeneration()).toBe(2)
      original.pushState('disconnected')
      expect(client.getState()).toBe('connected')
      replacement.pushState('reconnecting')
      expect(client.getState()).toBe('reconnecting')
      replacement.pushState('connected')
      expect(client.getState()).toBe('connected')
      expect((await loadStoredHostProfiles())?.[0]?.endpoint).toBe(LAN)
    } finally {
      follower.stop()
      client.close()
      observer.mockRestore()
    }
  })

  it('moves a LAN row onto Tailscale when LAN stops answering away from home', async () => {
    await savedRow(LAN)
    const { follower, dialed, answer, settleDial } = follow({
      saved: LAN,
      answering: new Set([TAILNET]),
      onRelay: () => true
    })
    follower.onConnected()
    await answer(1, [TAILNET, LAN])
    await settleDial(1)
    await settleDial(2)
    await vi.waitFor(() => expect(follower.directEndpoint()).toBe(TAILNET))
    expect(dialed).toEqual([LAN, TAILNET])
    expect(await loadStoredHostProfiles()).toEqual([expect.objectContaining({ endpoint: TAILNET })])
    follower.stop()
  })

  it('does not redial on every reconnect of a flapping Relay', async () => {
    await savedRow(LAN)
    let now = 1_000
    const { follower, dialed, answer, settleDial } = follow({
      saved: LAN,
      answering: new Set(),
      onRelay: () => true,
      now: () => now
    })
    follower.onConnected()
    await answer(1, [TAILNET, LAN])
    await settleDial(1)
    await settleDial(2)
    // Let the round finish and book its throttle before Relay reconnects.
    await new Promise((resolve) => setTimeout(resolve, 0))
    now += 5_000
    follower.onConnected()
    await answer(2, [TAILNET, LAN])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(dialed).toEqual([LAN, TAILNET])
    // Once the throttle lapses, a new connection tries again.
    now += 60_000
    follower.onConnected()
    await answer(3, [TAILNET, LAN])
    await vi.waitFor(() => expect(dialed).toEqual([LAN, TAILNET, LAN]))
    follower.stop()
  })

  it('drops a dial still in flight from the old network and starts over', async () => {
    await savedRow(LAN)
    const { follower, dialed, answer } = follow({
      saved: LAN,
      answering: new Set(),
      onRelay: () => true
    })
    follower.onConnected()
    await answer(1, [TAILNET, LAN])
    await vi.waitFor(() => expect(dialed).toEqual([LAN]))
    // The old dial never settles; only the abort lets the new network's round begin.
    follower.onNetworkMoved()
    await answer(2, [TAILNET, LAN])
    await vi.waitFor(() => expect(dialed).toEqual([LAN, LAN]))
    follower.stop()
  })

  it('never dials the other path while the saved endpoint is carrying the session', async () => {
    await savedRow(LAN)
    const { follower, dialed, answer } = follow({
      saved: LAN,
      answering: new Set([TAILNET]),
      onRelay: () => false
    })
    follower.onConnected()
    await answer(1, [TAILNET, LAN])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(dialed).toEqual([])
    follower.stop()
  })

  it('keeps the saved endpoint when direct comes back while the other path is dialing', async () => {
    await savedRow(LAN)
    let onRelay = true
    const { follower, dialed, answer, settleDial } = follow({
      saved: LAN,
      answering: new Set([TAILNET]),
      onRelay: () => onRelay
    })
    follower.onConnected()
    await answer(1, [TAILNET, LAN])
    await settleDial(1)
    await vi.waitFor(() => expect(dialed).toEqual([LAN, TAILNET]))
    onRelay = false
    await settleDial(2)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(follower.directEndpoint()).toBe(LAN)
    expect(await loadStoredHostProfiles()).toEqual([expect.objectContaining({ endpoint: LAN })])
    follower.stop()
  })
})

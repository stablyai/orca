import { beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const storage = vi.hoisted(() => new Map<string, string>())
const tokenReads = vi.hoisted(() => new Map<string, Deferred<string | null>>())
const keyReads = vi.hoisted(() => new Map<string, Deferred<unknown>>())
const cleanupCalls = vi.hoisted((): string[] => [])
const cleanupGate = vi.hoisted((): { current: Deferred<void> | null } => ({ current: null }))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value)),
    removeItem: vi.fn(async (key: string) => void storage.delete(key))
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => {}),
  deleteItemAsync: vi.fn(async () => {})
}))
vi.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length) }))
vi.mock('../host-credentials/host-device-token-store', () => ({
  readHostDeviceToken: vi.fn((id: string) => tokenReads.get(id)?.promise ?? Promise.resolve(null)),
  writeHostDeviceToken: vi.fn(async () => {})
}))
vi.mock('../host-credentials/host-device-key-store', () => ({
  readHostDeviceKey: vi.fn((id: string) => keyReads.get(id)?.promise ?? Promise.resolve(null)),
  deleteHostDeviceKey: vi.fn(async () => {}),
  evictHostDeviceKeyCache: vi.fn(() => {})
}))
vi.mock('../transport/relay/mobile-relay-orphan-cleanup', () => ({
  scheduleOrphanedMobileRelayCleanup: vi.fn(
    async (args: { hostIds: string[]; removeOverlay: (hostId: string) => Promise<void> }) => {
      cleanupCalls.push(...args.hostIds)
      await cleanupGate.current?.promise
      for (const hostId of args.hostIds) {
        await args.removeOverlay(hostId)
      }
    }
  )
}))

import { dropSharedHostListLoad } from './host-list-load-sharing'
import { loadHostCatalog, savePairedHost, updateHostNameAndEndpoint } from './host-store'
import { loadStoredHostProfiles, writeStoredHostProfiles } from './host-metadata-store'
import {
  loadMobileRelayHostOverlays,
  saveMobileRelayHostRouting
} from './mobile-relay-host-overlay-store'

const RELAY = {
  v: 1 as const,
  directorUrl: 'https://director.example.test',
  relayHostId: 'RelayHostId12345',
  cellUrl: 'https://relay.example.test',
  assignmentEpoch: 1,
  e2eeFraming: 2 as const
}

describe('host-store cold-start catalog loading', () => {
  beforeEach(() => {
    storage.clear()
    tokenReads.clear()
    keyReads.clear()
    cleanupCalls.length = 0
    cleanupGate.current = null
    dropSharedHostListLoad()
  })

  it('awaits profile device keys before resolving and runs orphan cleanup in background without double-scheduling', async () => {
    await writeStoredHostProfiles([
      {
        id: 'host-1',
        name: 'Desk',
        endpoint: 'ws://10.0.0.1:6768',
        publicKeyB64: 'pk1',
        lastConnected: 20
      }
    ])
    await saveMobileRelayHostRouting('host-1', RELAY)
    await saveMobileRelayHostRouting('host-orphan', { ...RELAY, relayHostId: 'OrphanHostId1234' })
    dropSharedHostListLoad()

    const tokenGate = deferred<string | null>()
    const keyGate = deferred<unknown>()
    tokenReads.set('host-1', tokenGate)
    keyReads.set('host-1', keyGate)
    cleanupGate.current = deferred<void>()

    const catalogPromise = loadHostCatalog()
    await vi.waitFor(() => expect(cleanupCalls).toEqual(['host-orphan']))

    // Resolving only the token must not settle the catalog before its device key loads.
    tokenGate.resolve('raw-bearer-token')
    let settled = false
    void catalogPromise.then(() => {
      settled = true
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)

    // Resolving the device key settles the catalog even while orphan cleanup is still pending.
    keyGate.resolve(null)
    const catalog = await catalogPromise
    expect(catalog.map((entry) => entry.id)).toEqual(['host-1'])
    expect(catalog[0]?.relay).toEqual(RELAY)

    // A second load while the first orphan cleanup is in flight must not double-schedule it.
    dropSharedHostListLoad()
    await loadHostCatalog()
    expect(cleanupCalls).toEqual(['host-orphan'])

    cleanupGate.current.resolve()
    await vi.waitFor(async () => {
      const remaining = await loadMobileRelayHostOverlays()
      expect(remaining.map((entry) => entry.hostId)).toEqual(['host-1'])
    })
  })

  it('defaults omitted or malformed autoConnect, persists edits, and preserves false across re-pairing', async () => {
    storage.set(
      'orca:hosts',
      JSON.stringify([
        {
          id: 'host-legacy',
          name: 'Workstation',
          endpoint: 'ws://192.0.2.10:6768',
          publicKeyB64: 'pk-legacy',
          lastConnected: 100
        },
        {
          id: 'host-salvaged',
          name: 'Office Mac',
          endpoint: 'ws://192.0.2.11:6768',
          publicKeyB64: 'pk-salvaged',
          lastConnected: 90,
          autoConnect: 'invalid'
        }
      ])
    )

    const initial = await loadStoredHostProfiles()
    expect(initial?.map((host) => [host.id, host.autoConnect])).toEqual([
      ['host-legacy', undefined],
      ['host-salvaged', undefined]
    ])

    await updateHostNameAndEndpoint('host-legacy', { autoConnect: false })
    expect((await loadStoredHostProfiles())?.find((h) => h.id === 'host-legacy')?.autoConnect).toBe(
      false
    )

    // Re-pairing with a snapshot that omits autoConnect must keep the user's false preference.
    await savePairedHost({
      id: 'host-legacy',
      name: 'Workstation',
      endpoint: 'ws://192.0.2.10:6768',
      deviceToken: 'tok-fresh',
      publicKeyB64: 'pk-legacy',
      lastConnected: 200
    })
    expect((await loadStoredHostProfiles())?.find((h) => h.id === 'host-legacy')?.autoConnect).toBe(
      false
    )

    await updateHostNameAndEndpoint('host-legacy', { autoConnect: true })
    expect((await loadStoredHostProfiles())?.find((h) => h.id === 'host-legacy')?.autoConnect).toBe(
      true
    )
  })
})

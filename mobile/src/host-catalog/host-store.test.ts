import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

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
vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length),
  getRandomValues: <T extends Uint8Array>(array: T): T => array.fill(0)
}))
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
import { loadHostCatalog, updateHostNameAndEndpoint } from './host-store'
import { loadStoredHostProfiles, writeStoredHostProfiles } from './host-metadata-store'
import { recordDirectConnection } from './host-connection-history'
import { adoptHostDirectEndpoint } from './host-direct-endpoint-persistence'
import { addressChoices } from './host-addresses'
import {
  clearPersistedHostInstallation,
  updateHostDescriptor
} from '../host-descriptors/host-descriptor-persistence'
import {
  directPairingInstallationIds,
  forgetHostInstallation
} from '../host-descriptors/direct-pairing-installations'

describe('host-store cold-start catalog loading', () => {
  beforeEach(() => {
    storage.clear()
    tokenReads.clear()
    keyReads.clear()
    cleanupCalls.length = 0
    cleanupGate.current = null
    forgetHostInstallation('host-1')
    dropSharedHostListLoad()
  })

  afterEach(() => {
    forgetHostInstallation('host-1')
  })

  it('merges pins with newer direct sessions and only follows moves after opting back in', async () => {
    const lan = 'ws://10.0.0.1:6768'
    const next = 'ws://10.0.0.2:6768'
    await writeStoredHostProfiles([
      { id: 'host-1', name: 'Desk', endpoint: lan, publicKeyB64: 'pk1', lastConnected: 400 }
    ])
    await Promise.all([
      recordDirectConnection('host-1', 'pk1', lan + '/private?ticket=ignored', 100),
      updateHostNameAndEndpoint('host-1', { endpoint: lan, pin: { address: lan, pinned: true } }),
      recordDirectConnection('host-1', 'pk1', lan, 200),
      recordDirectConnection('host-1', 'pk1', next, 300),
      recordDirectConnection('host-1', 'old-key', next, 500)
    ])
    await adoptHostDirectEndpoint('host-1', lan, next)
    const manual = (await loadStoredHostProfiles())![0]!
    expect(manual.endpoint).toBe(lan)
    expect(addressChoices(manual).all).toEqual([
      { address: lan, lastConnected: 200, pinned: true },
      { address: next, lastConnected: 300, pinned: false }
    ])
    await updateHostNameAndEndpoint('host-1', {
      endpoint: null,
      pin: { address: lan, pinned: false }
    })
    await adoptHostDirectEndpoint('host-1', lan, next)
    const automatic = (await loadStoredHostProfiles())![0]!
    expect(automatic.endpoint).toBe(next)
    expect(addressChoices(automatic).all.map((item) => item.address)).toEqual([next, lan])
  })

  it('evicts only the oldest unprotected address on connection and unpin', async () => {
    const endpoint = 'ws://10.0.0.1:6768'
    const addresses = Array.from({ length: 51 }, (_, index) => ({
      address: `ws://10.0.0.${index + 1}:6768`,
      lastConnected: index + 1,
      pinned: index === 1
    }))
    await writeStoredHostProfiles([
      {
        id: 'host-1',
        name: 'Desk',
        endpoint,
        directEndpointOrigin: 'manual',
        publicKeyB64: 'pk1',
        lastConnected: 51,
        addresses
      }
    ])
    await recordDirectConnection('host-1', 'pk1', 'ws://10.0.0.52:6768', 52)
    const rows = (await loadStoredHostProfiles())![0]!.addresses!
    expect(rows).toHaveLength(51)
    expect(rows.some((item) => item.address === 'ws://10.0.0.3:6768')).toBe(false)
    expect(rows.find((item) => item.address === 'ws://10.0.0.2:6768')?.pinned).toBe(true)
    await updateHostNameAndEndpoint('host-1', {
      pin: { address: 'ws://10.0.0.2:6768', pinned: false }
    })
    const remaining = (await loadStoredHostProfiles())![0]!.addresses!
    expect(remaining).toHaveLength(50)
    expect(remaining.some((item) => item.address === endpoint)).toBe(true)
    expect(remaining.some((item) => item.address === 'ws://10.0.0.2:6768')).toBe(false)
  })

  it('persists lastKnownInstallationId, seeds direct pairings on load, and clears it on endpoint change or revocation', async () => {
    await writeStoredHostProfiles([
      {
        id: 'host-1',
        name: 'Desk',
        endpoint: 'ws://10.0.0.1:6768',
        publicKeyB64: 'pk1',
        lastConnected: 20
      }
    ])
    tokenReads.set('host-1', { promise: Promise.resolve('raw-bearer-token'), resolve: () => {} })
    keyReads.set('host-1', { promise: Promise.resolve(null), resolve: () => {} })
    const reload = async () => (
      dropSharedHostListLoad(),
      (await loadHostCatalog())[0]?.lastKnownInstallationId
    )
    const desc = { machineName: 'Desk', platform: 'darwin' as const, machine: null }

    await updateHostDescriptor('host-1', { ...desc, installationId: 'inst-desk-1' })
    expect(await reload()).toBe('inst-desk-1')
    expect(directPairingInstallationIds(null)).toContain('inst-desk-1')
    await updateHostNameAndEndpoint('host-1', { personalName: 'My Desk' })
    expect(await reload()).toBe('inst-desk-1')
    await updateHostNameAndEndpoint('host-1', { endpoint: 'ws://10.0.0.2:6768' })
    expect(await reload()).toBeUndefined()
    expect(directPairingInstallationIds(null)).not.toContain('inst-desk-1')
    await updateHostDescriptor('host-1', { ...desc, installationId: 'inst-desk-2' })
    await clearPersistedHostInstallation('host-1')
    expect(await reload()).toBeUndefined()
  })
})

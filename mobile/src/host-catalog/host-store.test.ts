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
import * as hostActions from './host-action'
import { loadHostCatalog, savePairedHost, updateHostNameAndEndpoint } from './host-store'
import { STORED_HOST_PROFILES_STORAGE_KEY, writeStoredHostProfiles } from './host-metadata-store'
import { hostListMutationsSettled } from './host-list-mutation-queue'
import { isHostUserDisconnected, setHostUserDisconnected } from './host-user-disconnect'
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

  it('commits a new generation when a re-pair keeps the id, desktop and address', async () => {
    const publisher = vi.spyOn(hostActions, 'publishesHostActions').mockReturnValue(true)
    const host = {
      id: 'same-id',
      name: 'Desk',
      endpoint: 'ws://desk:6768',
      publicKeyB64: 'desktop',
      deviceToken: 'first',
      lastConnected: 20
    }
    try {
      await savePairedHost(host)
      const original = (await loadHostCatalog())[0]?.pairingGeneration
      expect(original).toBeTruthy()
      await savePairedHost({ ...host, deviceToken: 'second' })
      const replacement = (await loadHostCatalog())[0]?.pairingGeneration
      expect(replacement).toBeTruthy()
      expect(replacement).not.toBe(original)
      // No marker listener is installed here. A board closed during both
      // actions must still see a different namespace on its next launch.
      setHostUserDisconnected(host.id, true)
      await hostListMutationsSettled()
      const paused = (await loadHostCatalog())[0]
      expect(paused?.userDisconnected).toBe(true)
      expect(paused?.pairingGeneration).toBeTruthy()
      expect(paused?.pairingGeneration).not.toBe(replacement)
      setHostUserDisconnected(host.id, false)
      await hostListMutationsSettled()
      const resumed = (await loadHostCatalog())[0]
      expect(resumed?.userDisconnected).toBeUndefined()
      expect(resumed?.pairingGeneration).toBe(paused?.pairingGeneration)
    } finally {
      publisher.mockRestore()
    }
  })

  it('keeps the front app’s persisted pairing intact when an observer sees a revocation', async () => {
    const row = {
      id: 'host-observed',
      name: 'Desk',
      endpoint: 'ws://desk:6768',
      publicKeyB64: 'desk',
      lastConnected: 20,
      lastKnownInstallationId: 'current',
      userDisconnected: true
    }
    await writeStoredHostProfiles([row])
    const observer = vi.spyOn(hostActions, 'isHostCatalogObserver').mockReturnValue(true)
    try {
      await clearPersistedHostInstallation(row.id)
      expect(storage.get(STORED_HOST_PROFILES_STORAGE_KEY)).toBe(JSON.stringify([row]))
    } finally {
      observer.mockRestore()
    }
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

  it('holds a disconnected computer after a relaunch, and a list read in flight never undoes Connect', async () => {
    const row = {
      id: 'host-held',
      name: 'Desk',
      endpoint: 'ws://10.0.0.1:6768',
      publicKeyB64: 'pk1',
      lastConnected: 20
    }
    await writeStoredHostProfiles([{ ...row, userDisconnected: true }])
    await loadHostCatalog()
    expect(isHostUserDisconnected('host-held')).toBe(true)

    const read = loadHostCatalog()
    setHostUserDisconnected('host-held', false)
    await read
    expect(isHostUserDisconnected('host-held')).toBe(false)
    await hostListMutationsSettled()
    const stored = () => JSON.parse(storage.get(STORED_HOST_PROFILES_STORAGE_KEY)!)[0]
    expect(stored().userDisconnected).toBeUndefined()

    setHostUserDisconnected('host-held', true)
    await hostListMutationsSettled()
    expect(stored().userDisconnected).toBe(true)
  })
})

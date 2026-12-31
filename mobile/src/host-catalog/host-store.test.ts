import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

const storage = vi.hoisted(() => new Map<string, string>())
const tokenReads = vi.hoisted(() => new Map<string, Deferred<string | null>>())
const keyReads = vi.hoisted(() => new Map<string, Deferred<unknown>>())
const cleanupCalls = vi.hoisted((): string[] => [])
const cleanupGate = vi.hoisted((): { current: Deferred<void> | null } => ({ current: null }))
const accountRead = vi.hoisted((): { loaded: boolean; signInKey: string | null | undefined } => ({
  loaded: true,
  signInKey: null
}))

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
vi.mock('../account/phone-account', () => ({
  phoneAccount: {
    load: vi.fn(async () => accountRead.loaded),
    signInKey: () => accountRead.signInKey
  }
}))

import { dropSharedHostListLoad } from './host-list-load-sharing'
import {
  loadHostCatalog,
  loadHostCatalogWithAuthority,
  rereadHostCatalogWithAuthority,
  updateHostNameAndEndpoint
} from './host-store'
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
    accountRead.loaded = true
    accountRead.signInKey = null
    forgetHostInstallation('host-1')
    dropSharedHostListLoad()
  })

  afterEach(() => {
    forgetHostInstallation('host-1')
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

  it('marks a sign-in-host catalog non-authoritative while sign-in cannot be read, and unreadable storage likewise', async () => {
    await writeStoredHostProfiles([
      {
        id: 'host-signin',
        name: 'Sign-in Mac',
        endpoint: 'ws://10.0.0.1:6768',
        publicKeyB64: 'pk1',
        lastConnected: 20,
        openedBy: 'signin-a'
      }
    ])
    tokenReads.set('host-signin', {
      promise: Promise.resolve('raw-bearer-token'),
      resolve: () => {}
    })
    keyReads.set('host-signin', { promise: Promise.resolve(null), resolve: () => {} })
    accountRead.loaded = false
    accountRead.signInKey = undefined
    dropSharedHostListLoad()
    await expect(loadHostCatalogWithAuthority()).resolves.toEqual({
      catalog: [],
      authoritative: false,
      pairedHostIds: []
    })

    accountRead.loaded = true
    accountRead.signInKey = 'signin-a'
    dropSharedHostListLoad()
    const resolved = await loadHostCatalogWithAuthority()
    expect(resolved.authoritative).toBe(true)
    expect(resolved.catalog.map(({ id }) => id)).toEqual(['host-signin'])
    expect(resolved.pairedHostIds).toEqual(['host-signin'])

    accountRead.loaded = false
    accountRead.signInKey = undefined
    await expect(rereadHostCatalogWithAuthority()).resolves.toEqual({
      catalog: [],
      authoritative: false,
      pairedHostIds: []
    })
    accountRead.loaded = true
    accountRead.signInKey = 'signin-a'
    const reread = await rereadHostCatalogWithAuthority()
    expect(reread.authoritative).toBe(true)
    expect(reread.catalog.map(({ id }) => id)).toEqual(['host-signin'])

    storage.set(STORED_HOST_PROFILES_STORAGE_KEY, '{not-json')
    dropSharedHostListLoad()
    await expect(loadHostCatalogWithAuthority()).resolves.toEqual({
      catalog: [],
      authoritative: false,
      pairedHostIds: []
    })

    await writeStoredHostProfiles([
      {
        id: 'host-code',
        name: 'Code-paired Mac',
        endpoint: 'ws://10.0.0.2:6768',
        publicKeyB64: 'pk2',
        lastConnected: 20
      }
    ])
    accountRead.loaded = false
    accountRead.signInKey = undefined
    dropSharedHostListLoad()
    const codePaired = await loadHostCatalogWithAuthority()
    expect(codePaired.authoritative).toBe(true)
    expect(codePaired.catalog.map(({ id }) => id)).toEqual(['host-code'])
  })

  it('keeps a partially parsed host catalog non-authoritative while preserving salvage', async () => {
    await writeStoredHostProfiles([
      {
        id: 'host-valid',
        name: 'Valid Mac',
        endpoint: 'ws://10.0.0.3:6768',
        publicKeyB64: 'pk3',
        lastConnected: 20
      }
    ])
    const raw: unknown = JSON.parse(storage.get(STORED_HOST_PROFILES_STORAGE_KEY) ?? 'null')
    expect(Array.isArray(raw)).toBe(true)
    if (!Array.isArray(raw)) {
      return
    }
    raw.push({
      id: 'host-invalid',
      name: 'Broken Mac',
      endpoint: 'ws://10.0.0.4:6768',
      publicKeyB64: 'pk4',
      lastConnected: null
    })
    storage.set(STORED_HOST_PROFILES_STORAGE_KEY, JSON.stringify(raw))
    dropSharedHostListLoad()
    const partial = await loadHostCatalogWithAuthority()
    expect(partial.catalog.map(({ id }) => id)).toEqual(['host-valid'])
    expect(partial.authoritative).toBe(false)
    expect(partial.pairedHostIds).toEqual(['host-valid'])
    await expect(loadHostCatalog()).resolves.toHaveLength(1)
  })
})

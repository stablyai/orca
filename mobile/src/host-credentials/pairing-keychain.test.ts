import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => new Map<string, string>())
const secureEntries = vi.hoisted(
  () => new Map<string, { value: string; keychainAccessible: number | undefined }>()
)
const phoneState = vi.hoisted(() => ({ locked: false }))
const mockPlatform = vi.hoisted(() => ({ OS: 'ios' }))

const { WHEN_UNLOCKED, AFTER_FIRST_UNLOCK } = vi.hoisted(() => ({
  WHEN_UNLOCKED: 1,
  AFTER_FIRST_UNLOCK: 2
}))

vi.mock('react-native', () => ({ Platform: mockPlatform }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value)),
    removeItem: vi.fn(async (key: string) => void storage.delete(key)),
    multiGet: vi.fn(async (keys: string[]) => keys.map((key) => [key, storage.get(key) ?? null]))
  }
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: WHEN_UNLOCKED,
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: AFTER_FIRST_UNLOCK,
  getItemAsync: vi.fn(async (key: string) => {
    const entry = secureEntries.get(key)
    if (!entry) {
      return null
    }
    if (phoneState.locked && entry.keychainAccessible === WHEN_UNLOCKED) {
      throw new Error('User interaction is not allowed')
    }
    return entry.value
  }),
  setItemAsync: vi.fn(
    async (key: string, value: string, options?: { keychainAccessible?: number }) => {
      if (phoneState.locked && options?.keychainAccessible === WHEN_UNLOCKED) {
        throw new Error('User interaction is not allowed')
      }
      secureEntries.set(key, { value, keychainAccessible: options?.keychainAccessible })
    }
  ),
  deleteItemAsync: vi.fn(async (key: string) => {
    secureEntries.delete(key)
  })
}))

import * as SecureStore from 'expo-secure-store'
import { pairingCredentialAvailableWhileLocked } from './pairing-keychain-accessibility'

describe('pairing-keychain accessibility and migration', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    storage.clear()
    secureEntries.clear()
    phoneState.locked = false
    mockPlatform.OS = 'ios'
  })

  it('stores per-host device tokens and keys with AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY while keeping default items WHEN_UNLOCKED_THIS_DEVICE_ONLY', async () => {
    const { writePairingKeychainItem } = await import('./pairing-keychain')
    const { writeHostDeviceToken, readHostDeviceToken } = await import('./host-device-token-store')
    const { activateHostDeviceKey, evictHostDeviceKeyCache, readHostDeviceKey } =
      await import('./host-device-key-store')
    const { DEVICE_STORE_KEY_ITEM } = await import('../device-store/device-store-key')

    await writeHostDeviceToken('host-1', 'tok-123')
    await activateHostDeviceKey(
      'host-1',
      {
        publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
        secretKeyB64: Buffer.alloc(64, 2).toString('base64')
      },
      'dev-1'
    )
    await writePairingKeychainItem(DEVICE_STORE_KEY_ITEM, 'deadbeef')
    await writePairingKeychainItem('orca.mobile-relay.pairing-journal.v1', '{"journalId":"j1"}')

    expect(secureEntries.get('orca.host-token.host-1')?.keychainAccessible).toBe(AFTER_FIRST_UNLOCK)
    expect(secureEntries.get('orca.host-device-key.host-1')?.keychainAccessible).toBe(
      AFTER_FIRST_UNLOCK
    )
    expect(secureEntries.get(DEVICE_STORE_KEY_ITEM)?.keychainAccessible).toBe(WHEN_UNLOCKED)
    expect(secureEntries.get('orca.mobile-relay.pairing-journal.v1')?.keychainAccessible).toBe(
      WHEN_UNLOCKED
    )

    // While locked, per-host credentials remain readable while default items stay blocked.
    phoneState.locked = true
    evictHostDeviceKeyCache('host-1')
    expect(await readHostDeviceToken('host-1')).toBe('tok-123')
    expect((await readHostDeviceKey('host-1'))?.state).toBe('active')

    const { readPairingKeychainItem } = await import('./pairing-keychain')
    await expect(readPairingKeychainItem(DEVICE_STORE_KEY_ITEM)).rejects.toThrow(
      'User interaction is not allowed'
    )
  })

  it('migrates legacy WHEN_UNLOCKED per-host items on unlocked read once so subsequent locked reads succeed', async () => {
    secureEntries.set('orca.host-token.legacy-host', {
      value: 'legacy-token',
      keychainAccessible: WHEN_UNLOCKED
    })

    const { readHostDeviceToken } = await import('./host-device-token-store')

    // First read while locked fails before migration.
    phoneState.locked = true
    await expect(readHostDeviceToken('legacy-host')).rejects.toThrow(
      'User interaction is not allowed'
    )

    // Unlocked read succeeds and migrates the entry to AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY.
    phoneState.locked = false
    expect(await readHostDeviceToken('legacy-host')).toBe('legacy-token')
    expect(secureEntries.get('orca.host-token.legacy-host')?.keychainAccessible).toBe(
      AFTER_FIRST_UNLOCK
    )
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1)

    // Subsequent unlocked read does not rewrite the keychain again.
    expect(await readHostDeviceToken('legacy-host')).toBe('legacy-token')
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1)

    // Locked read now succeeds without re-pairing.
    phoneState.locked = true
    expect(await readHostDeviceToken('legacy-host')).toBe('legacy-token')
  })
})

it('limits locked-phone access to paired sends and encrypted reply recovery', () => {
  expect(pairingCredentialAvailableWhileLocked('orca.host-token.paired-host', 'ios')).toBe(true)
  expect(
    pairingCredentialAvailableWhileLocked('orca.mobile-relay.credentials.paired-host', 'ios')
  ).toBe(true)
  expect(pairingCredentialAvailableWhileLocked('orca.notification-reply-key.v1', 'ios')).toBe(true)
  expect(pairingCredentialAvailableWhileLocked('orca.notification-reply-key.v1', 'android')).toBe(
    false
  )
  for (const platform of ['ios', 'android', 'web']) {
    expect(pairingCredentialAvailableWhileLocked('orca.device-store-key.v1', platform)).toBe(false)
    expect(pairingCredentialAvailableWhileLocked('orca.pairing-journal.secrets', platform)).toBe(
      false
    )
  }
  expect(pairingCredentialAvailableWhileLocked('orca.host-token.paired-host', 'android')).toBe(
    false
  )
})

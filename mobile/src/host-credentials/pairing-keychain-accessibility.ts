import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'

// Why: *_THIS_DEVICE_ONLY keeps pairing credentials off iCloud Keychain and backup restores.
export type PairingKeychainAccessibility = 'when-unlocked' | 'after-first-unlock'

export type PairingKeychainOptions = {
  accessibility?: PairingKeychainAccessibility
}

export function pairingCredentialAvailableWhileLocked(key: string, platform: string): boolean {
  return (
    platform === 'ios' &&
    (key.startsWith('orca.host-token.') ||
      key.startsWith('orca.host-device-key.') ||
      key.startsWith('orca.mobile-relay.credentials.') ||
      key === 'orca.notification-reply-key.v1')
  )
}

export function resolvePairingKeychainAccessibility(
  key: string,
  options?: PairingKeychainOptions
): PairingKeychainAccessibility {
  if (options?.accessibility) {
    return options.accessibility
  }
  return pairingCredentialAvailableWhileLocked(key, Platform.OS)
    ? 'after-first-unlock'
    : 'when-unlocked'
}

const ACCESSIBILITY_MIGRATED_PREFIX = 'orca:pairing-keychain-after-first-unlock:'
const migratedAfterFirstUnlock = new Set<string>()
const keyMutationRevisions = new Map<string, number>()

function accessibilityMigratedKey(key: string): string {
  return `${ACCESSIBILITY_MIGRATED_PREFIX}${key}`
}

export function keychainAccessibleFor(accessibility: PairingKeychainAccessibility): number {
  return accessibility === 'after-first-unlock'
    ? SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY
    : SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
}

const SERVICE_PREFIX = 'orca.pairing.v'

export function pairingKeychainOptionsForGeneration(
  generation: number,
  accessibility: PairingKeychainAccessibility = 'when-unlocked'
): SecureStore.SecureStoreOptions {
  const keychainAccessible = keychainAccessibleFor(accessibility)
  const keychainService = generation <= 0 ? undefined : `${SERVICE_PREFIX}${generation}`
  return keychainService ? { keychainAccessible, keychainService } : { keychainAccessible }
}

export function getKeyMutationRevision(key: string): number {
  return keyMutationRevisions.get(key) ?? 0
}

export function bumpKeyMutationRevision(key: string): void {
  keyMutationRevisions.set(key, getKeyMutationRevision(key) + 1)
}

export async function syncAccessibilityMigrationMarker(
  key: string,
  accessibility: PairingKeychainAccessibility
): Promise<void> {
  if (Platform.OS !== 'ios') {
    return
  }
  if (accessibility === 'after-first-unlock') {
    migratedAfterFirstUnlock.add(key)
    await AsyncStorage.setItem(accessibilityMigratedKey(key), '1').catch(() => {})
    return
  }
  migratedAfterFirstUnlock.delete(key)
  await AsyncStorage.removeItem(accessibilityMigratedKey(key)).catch(() => {})
}

export async function clearAccessibilityMigrationMarker(key: string): Promise<void> {
  if (Platform.OS !== 'ios') {
    return
  }
  migratedAfterFirstUnlock.delete(key)
  await AsyncStorage.removeItem(accessibilityMigratedKey(key)).catch(() => {})
}

// Re-write legacy WHEN_UNLOCKED per-host items on unlocked iOS reads so existing users stay paired.
export async function maybeMigrateToAfterFirstUnlock(args: {
  key: string
  value: string
  revisionBeforeRead: number
  enqueue: (operation: () => Promise<void>) => Promise<void>
  writeMigrated: () => Promise<void>
}): Promise<void> {
  if (Platform.OS !== 'ios' || migratedAfterFirstUnlock.has(args.key)) {
    return
  }
  const marker = await AsyncStorage.getItem(accessibilityMigratedKey(args.key)).catch(() => null)
  if (marker === '1') {
    migratedAfterFirstUnlock.add(args.key)
    return
  }
  await args
    .enqueue(async () => {
      if (
        migratedAfterFirstUnlock.has(args.key) ||
        getKeyMutationRevision(args.key) !== args.revisionBeforeRead
      ) {
        return
      }
      await args.writeMigrated()
      migratedAfterFirstUnlock.add(args.key)
      await AsyncStorage.setItem(accessibilityMigratedKey(args.key), '1').catch(() => {})
    })
    .catch(() => {})
}

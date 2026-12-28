import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import { multiGetAsyncStorage } from '../storage/async-storage-batch'
import {
  bumpKeyMutationRevision,
  clearAccessibilityMigrationMarker,
  getKeyMutationRevision,
  keychainAccessibleFor,
  maybeMigrateToAfterFirstUnlock,
  syncAccessibilityMigrationMarker,
  type PairingKeychainAccessibility,
  type PairingKeychainOptions
} from './pairing-keychain-accessibility'

export type { PairingKeychainAccessibility, PairingKeychainOptions }

const GENERATION_STORAGE_KEY = 'orca:pairing-keychain-generation'
const PRESENCE_STORAGE_PREFIX = 'orca:pairing-keychain-presence:'
const SERVICE_PREFIX = 'orca.pairing.v'
// Why: every generation adds one read probe per miss; bound pathological recovery cost.
const MAX_GENERATION = 8

// A new keychain service selects a fresh Android alias to recover alias-local encryption faults (#6600).
function serviceForGeneration(generation: number): string | undefined {
  // Why: generation 0 must keep expo's default service so existing credentials stay readable.
  return generation <= 0 ? undefined : `${SERVICE_PREFIX}${generation}`
}

function optionsForGeneration(
  generation: number,
  accessibility: PairingKeychainAccessibility = 'when-unlocked'
): SecureStore.SecureStoreOptions {
  const keychainAccessible = keychainAccessibleFor(accessibility)
  const keychainService = serviceForGeneration(generation)
  return keychainService ? { keychainAccessible, keychainService } : { keychainAccessible }
}

type LoadedGeneration =
  | { generation: number; pending: boolean; reliable: true }
  | { generation: 0; pending: false; reliable: false; error: unknown }

type GenerationState = { generation: number; pending: boolean }
type PresenceChange = { storageKey: string; previousRaw: string | null }

let cachedGeneration: GenerationState | null = null
let inflightGenerationLoad: Promise<LoadedGeneration> | null = null
let keychainMutation: Promise<void> = Promise.resolve()
// Per-key write/delete tails so reading host B never stalls behind host A's background scrub or cleanup.
const pendingMutationsByKey = new Map<string, Promise<void>>()

function parseGeneration(raw: string | null): LoadedGeneration {
  if (raw === null) {
    return { generation: 0, pending: false, reliable: true }
  }
  const pending = raw.endsWith(':pending')
  const generationRaw = pending ? raw.slice(0, -':pending'.length) : raw
  const parsed = Number(generationRaw)
  if (
    !Number.isInteger(parsed) ||
    parsed < 0 ||
    parsed > MAX_GENERATION ||
    (pending && parsed === 0) ||
    String(parsed) !== generationRaw
  ) {
    return {
      generation: 0,
      pending: false,
      reliable: false,
      error: new Error('pairing keychain generation record is invalid')
    }
  }
  return { generation: parsed, pending, reliable: true }
}

function parsePresenceGeneration(raw: string | null): number | null {
  if (raw === null) {
    return null
  }
  const parsed = Number(raw)
  if (
    !Number.isInteger(parsed) ||
    parsed < 0 ||
    parsed > MAX_GENERATION ||
    String(parsed) !== raw
  ) {
    throw new Error('pairing keychain presence record is invalid')
  }
  return parsed
}

function presenceStorageKey(key: string): string {
  return `${PRESENCE_STORAGE_PREFIX}${key}`
}

async function loadPresenceAndGeneration(key: string): Promise<{
  presenceGeneration: number | null
  loadedGeneration?: LoadedGeneration
}> {
  if (Platform.OS !== 'android') {
    return { presenceGeneration: null }
  }
  if (cachedGeneration === null) {
    const [presenceRaw = null, generationRaw = null] = await multiGetAsyncStorage([
      presenceStorageKey(key),
      GENERATION_STORAGE_KEY
    ])
    const loadedGeneration = parseGeneration(generationRaw)
    if (loadedGeneration.reliable) {
      cachedGeneration = {
        generation: loadedGeneration.generation,
        pending: loadedGeneration.pending
      }
    }
    return {
      presenceGeneration: parsePresenceGeneration(presenceRaw),
      loadedGeneration
    }
  }
  return {
    presenceGeneration: parsePresenceGeneration(await AsyncStorage.getItem(presenceStorageKey(key)))
  }
}

async function loadGeneration(): Promise<LoadedGeneration> {
  if (cachedGeneration !== null) {
    return { ...cachedGeneration, reliable: true }
  }
  const load =
    inflightGenerationLoad ??
    (async (): Promise<LoadedGeneration> => {
      try {
        const loaded = parseGeneration(await AsyncStorage.getItem(GENERATION_STORAGE_KEY))
        if (loaded.reliable) {
          cachedGeneration = { generation: loaded.generation, pending: loaded.pending }
        }
        return loaded
      } catch (error) {
        // Why: don't cache or rotate from a guess; a later read may recover the durable pointer.
        return { generation: 0, pending: false, reliable: false, error }
      }
    })().finally(() => {
      if (inflightGenerationLoad === load) {
        inflightGenerationLoad = null
      }
    })
  inflightGenerationLoad = load
  return load
}

// Why: reads only walk back from the recorded generation, so persist before writing under it.
async function commitGeneration(generation: number, pending: boolean): Promise<void> {
  const raw = pending ? `${generation}:pending` : String(generation)
  await AsyncStorage.setItem(GENERATION_STORAGE_KEY, raw)
  cachedGeneration = { generation, pending }
}

function enqueueKeychainMutation(key: string, operation: () => Promise<void>): Promise<void> {
  const mutation = keychainMutation.then(operation)
  const settled = mutation.catch(() => {})
  keychainMutation = settled
  pendingMutationsByKey.set(key, settled)
  void settled.finally(() => {
    if (pendingMutationsByKey.get(key) === settled) {
      pendingMutationsByKey.delete(key)
    }
  })
  return mutation
}

async function preparePresenceWrite(
  key: string,
  generation: number
): Promise<PresenceChange | null> {
  if (Platform.OS !== 'android') {
    return null
  }
  // Why: Expo Android returns null for both absent and undecryptable entries.
  const storageKey = presenceStorageKey(key)
  const previousRaw = await AsyncStorage.getItem(storageKey)
  parsePresenceGeneration(previousRaw)
  await AsyncStorage.setItem(storageKey, String(generation))
  return { storageKey, previousRaw }
}

async function restorePresence(change: PresenceChange | null): Promise<void> {
  if (!change) {
    return
  }
  if (change.previousRaw === null) {
    await AsyncStorage.removeItem(change.storageKey)
    return
  }
  await AsyncStorage.setItem(change.storageKey, change.previousRaw)
}

async function setItemAtGeneration(
  key: string,
  value: string,
  generation: number,
  accessibility: PairingKeychainAccessibility
): Promise<void> {
  const presenceChange = await preparePresenceWrite(key, generation)
  try {
    await SecureStore.setItemAsync(key, value, optionsForGeneration(generation, accessibility))
  } catch (error) {
    // Why: a failed rollback leaves reads fail-closed at the attempted generation.
    await restorePresence(presenceChange).catch(() => {})
    throw error
  }
}

// signal: a caller that stopped waiting skips the native read once queued mutations clear.
export async function readPairingKeychainItem(
  key: string,
  signal?: AbortSignal,
  options?: PairingKeychainOptions
): Promise<string | null> {
  const accessibility = options?.accessibility ?? 'when-unlocked'
  const pendingForKey = pendingMutationsByKey.get(key)
  if (pendingForKey) {
    await pendingForKey
  }
  if (signal?.aborted) {
    return null
  }
  const revisionBeforeRead = getKeyMutationRevision(key)
  const { presenceGeneration, loadedGeneration } = await loadPresenceAndGeneration(key)
  if (signal?.aborted) {
    return null
  }
  const migrate = (value: string, generation: number) =>
    maybeMigrateToAfterFirstUnlock({
      key,
      value,
      revisionBeforeRead,
      enqueue: (operation) => enqueueKeychainMutation(key, operation),
      writeMigrated: () =>
        SecureStore.setItemAsync(key, value, optionsForGeneration(generation, 'after-first-unlock'))
    })
  if (presenceGeneration !== null) {
    const value = await SecureStore.getItemAsync(
      key,
      optionsForGeneration(presenceGeneration, accessibility)
    )
    if (value === null) {
      // Treat Android’s absent/undecryptable null as absent so orphan cleanup remains reachable.
      // Keep presence to prevent resurrecting an older secret; delete or re-pair clears it.
      return null
    }
    if (accessibility === 'after-first-unlock' && !signal?.aborted) {
      await migrate(value, presenceGeneration)
    }
    return value
  }
  const loaded = loadedGeneration ?? (await loadGeneration())
  const firstCandidate = loaded.reliable ? loaded.generation : MAX_GENERATION
  for (let candidate = firstCandidate; candidate >= 0 && !signal?.aborted; candidate -= 1) {
    const value = await SecureStore.getItemAsync(
      key,
      optionsForGeneration(candidate, accessibility)
    )
    if (value !== null) {
      if (accessibility === 'after-first-unlock' && !signal?.aborted) {
        await migrate(value, candidate)
      }
      return value
    }
  }
  return null
}

async function writePairingKeychainItemImpl(
  key: string,
  value: string,
  accessibility: PairingKeychainAccessibility
): Promise<void> {
  bumpKeyMutationRevision(key)
  const loaded = await loadGeneration()
  if (!loaded.reliable) {
    throw loaded.error
  }
  const generation = loaded.generation
  let firstError: unknown
  try {
    await setItemAtGeneration(key, value, generation, accessibility)
    if (loaded.pending) {
      await commitGeneration(generation, false)
    }
    await syncAccessibilityMigrationMarker(key, accessibility)
    return
  } catch (error) {
    firstError = error
  }

  // Why: retry an unconfirmed alias instead of exhausting generations on a device-wide failure.
  if (loaded.pending || !isAndroidEncryptionFailure(firstError)) {
    throw firstError
  }
  const rotated = generation + 1
  if (rotated > MAX_GENERATION) {
    throw firstError
  }
  try {
    await commitGeneration(rotated, true)
  } catch {
    throw firstError
  }
  try {
    await setItemAtGeneration(key, value, rotated, accessibility)
    await commitGeneration(rotated, false)
    await syncAccessibilityMigrationMarker(key, accessibility)
  } catch {
    throw firstError
  }
}

function isAndroidEncryptionFailure(error: unknown): boolean {
  if (Platform.OS !== 'android' || !error || typeof error !== 'object') {
    return false
  }
  const message = 'message' in error ? error.message : null
  return typeof message === 'string' && message.includes('Could not encrypt the value for key')
}

export function writePairingKeychainItem(
  key: string,
  value: string,
  options?: PairingKeychainOptions
): Promise<void> {
  const accessibility = options?.accessibility ?? 'when-unlocked'
  return enqueueKeychainMutation(key, () => writePairingKeychainItemImpl(key, value, accessibility))
}

async function deletePairingKeychainItemImpl(key: string): Promise<void> {
  bumpKeyMutationRevision(key)
  const loaded = await loadGeneration()
  const firstCandidate = loaded.reliable ? loaded.generation : MAX_GENERATION
  let firstError: unknown
  for (let candidate = firstCandidate; candidate >= 0; candidate -= 1) {
    try {
      await SecureStore.deleteItemAsync(key, optionsForGeneration(candidate))
    } catch (error) {
      firstError ??= error
    }
  }
  if (firstError !== undefined) {
    throw firstError
  }
  if (Platform.OS === 'android') {
    await AsyncStorage.removeItem(presenceStorageKey(key))
  }
  await clearAccessibilityMigrationMarker(key)
}

export function deletePairingKeychainItem(key: string): Promise<void> {
  return enqueueKeychainMutation(key, () => deletePairingKeychainItemImpl(key))
}

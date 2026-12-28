import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { AppState, Platform } from 'react-native'
import { pairingCredentialAvailableWhileLocked } from './pairing-keychain-accessibility'
import { multiGetAsyncStorage } from '../storage/async-storage-batch'

// Why: WHEN_UNLOCKED_THIS_DEVICE_ONLY keeps pairing credentials off iCloud Keychain and backup restores.
const BASE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
}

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

function optionsForGeneration(generation: number, key: string): SecureStore.SecureStoreOptions {
  const keychainService = serviceForGeneration(generation)
  const options = pairingCredentialAvailableWhileLocked(key, Platform.OS)
    ? { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }
    : BASE_OPTIONS
  return keychainService ? { ...options, keychainService } : options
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

async function setItemAtGeneration(key: string, value: string, generation: number): Promise<void> {
  const presenceChange = await preparePresenceWrite(key, generation)
  try {
    await SecureStore.setItemAsync(key, value, optionsForGeneration(generation, key))
  } catch (error) {
    // Why: a failed rollback leaves reads fail-closed at the attempted generation.
    await restorePresence(presenceChange).catch(() => {})
    throw error
  }
}

// signal: a caller that stopped waiting skips the native read once queued mutations clear.
export async function readPairingKeychainItem(
  key: string,
  signal?: AbortSignal
): Promise<string | null> {
  const pendingForKey = pendingMutationsByKey.get(key)
  if (pendingForKey) {
    await pendingForKey
  }
  if (signal?.aborted) {
    return null
  }
  const { presenceGeneration, loadedGeneration } = await loadPresenceAndGeneration(key)
  if (signal?.aborted) {
    return null
  }
  if (presenceGeneration !== null) {
    const value = await SecureStore.getItemAsync(key, optionsForGeneration(presenceGeneration, key))
    if (value === null) {
      // Treat Android’s absent/undecryptable null as absent so orphan cleanup remains reachable.
      // Keep presence to prevent resurrecting an older secret; delete or re-pair clears it.
      return null
    }
    return value
  }
  const loaded = loadedGeneration ?? (await loadGeneration())
  const firstCandidate = loaded.reliable ? loaded.generation : MAX_GENERATION
  for (let candidate = firstCandidate; candidate >= 0 && !signal?.aborted; candidate -= 1) {
    const value = await SecureStore.getItemAsync(key, optionsForGeneration(candidate, key))
    if (value !== null) {
      await migrateBackgroundCredential(key, candidate)
      return value
    }
  }
  return null
}

const migratedBackgroundCredentials = new Set<string>()

async function migrateBackgroundCredential(key: string, generation: number): Promise<void> {
  if (
    !pairingCredentialAvailableWhileLocked(key, Platform.OS) ||
    AppState.currentState !== 'active' ||
    migratedBackgroundCredentials.has(key)
  ) {
    return
  }
  await enqueueKeychainMutation(key, async () => {
    const options = optionsForGeneration(generation, key)
    // Re-read under the write queue so migration cannot replace a rotated credential with an old value.
    const current = await SecureStore.getItemAsync(key, options)
    if (current !== null) {
      await SecureStore.setItemAsync(key, current, options)
      migratedBackgroundCredentials.add(key)
    }
  }).catch(() => {})
}

async function writePairingKeychainItemImpl(key: string, value: string): Promise<void> {
  const loaded = await loadGeneration()
  if (!loaded.reliable) {
    throw loaded.error
  }
  const generation = loaded.generation
  let firstError: unknown
  try {
    await setItemAtGeneration(key, value, generation)
    if (loaded.pending) {
      await commitGeneration(generation, false)
    }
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
    await setItemAtGeneration(key, value, rotated)
    await commitGeneration(rotated, false)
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

export function writePairingKeychainItem(key: string, value: string): Promise<void> {
  return enqueueKeychainMutation(key, () => writePairingKeychainItemImpl(key, value))
}

async function deletePairingKeychainItemImpl(key: string): Promise<void> {
  const loaded = await loadGeneration()
  const firstCandidate = loaded.reliable ? loaded.generation : MAX_GENERATION
  let firstError: unknown
  for (let candidate = firstCandidate; candidate >= 0; candidate -= 1) {
    try {
      await SecureStore.deleteItemAsync(key, optionsForGeneration(candidate, key))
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
}

export function deletePairingKeychainItem(key: string): Promise<void> {
  return enqueueKeychainMutation(key, () => deletePairingKeychainItemImpl(key))
}

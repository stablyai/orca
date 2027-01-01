import { Platform } from 'react-native'
import * as z from 'zod'
import {
  deletePairingKeychainItem,
  readPairingKeychainItem,
  writePairingKeychainItem
} from './pairing-keychain'
import { generateMobileDeviceKeyPair } from './mobile-device-key'
import {
  deleteReportedDeviceLabel,
  evictReportedDeviceLabelCache
} from './reported-device-label-store'
import { decodeCanonicalBase64Bytes } from '../transport/encryption/base64-byte-codec'

// SecureStore keys must match [A-Za-z0-9._-].
const DEVICE_KEY_PREFIX = 'orca.host-device-key.'
const DEVICE_KEY_KEYCHAIN_OPTIONS = { accessibility: 'after-first-unlock' } as const

const BaseRecordSchema = z
  .object({
    v: z.literal(1),
    publicKeyB64: z.string().min(1),
    secretKeyB64: z.string().min(1)
  })
  .strict()

const PendingMobileDeviceKeySchema = BaseRecordSchema.extend({
  state: z.literal('pending')
}).strict()

const ActiveMobileDeviceKeySchema = BaseRecordSchema.extend({
  state: z.literal('active'),
  deviceId: z.string().min(1)
}).strict()

const MobileDeviceKeyRecordSchema = z.discriminatedUnion('state', [
  PendingMobileDeviceKeySchema,
  ActiveMobileDeviceKeySchema
])

export type PendingMobileDeviceKeyRecord = z.infer<typeof PendingMobileDeviceKeySchema>
export type ActiveMobileDeviceKeyRecord = z.infer<typeof ActiveMobileDeviceKeySchema>
export type MobileDeviceKeyRecord = z.infer<typeof MobileDeviceKeyRecordSchema>

// Cache keychain lookups per host; undefined means not yet loaded, null means confirmed absent.
const keyCache = new Map<string, MobileDeviceKeyRecord | null>()
const pendingLoads = new Map<string, Promise<MobileDeviceKeyRecord | null>>()
const keyMutationListeners = new Set<(hostId: string) => void>()

export function onHostDeviceKeyMutated(listener: (hostId: string) => void): () => void {
  keyMutationListeners.add(listener)
  return () => keyMutationListeners.delete(listener)
}

export function hasLoadedHostDeviceKey(hostId: string): boolean {
  return Platform.OS === 'web' || keyCache.has(hostId)
}

function storageKey(hostId: string): string {
  return `${DEVICE_KEY_PREFIX}${hostId}`
}

function parseRecord(raw: string | null): MobileDeviceKeyRecord | null {
  if (!raw) {
    return null
  }
  try {
    const parsed = MobileDeviceKeyRecordSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      return null
    }
    const pub = decodeCanonicalBase64Bytes(parsed.data.publicKeyB64)
    const sec = decodeCanonicalBase64Bytes(parsed.data.secretKeyB64)
    if (!pub || pub.byteLength !== 32 || !sec || sec.byteLength !== 64) {
      return null
    }
    return parsed.data
  } catch {
    return null
  }
}

export function peekActiveHostDeviceKey(hostId: string): ActiveMobileDeviceKeyRecord | null {
  if (Platform.OS === 'web') {
    return null
  }
  const cached = keyCache.get(hostId)
  return cached?.state === 'active' ? cached : null
}

export async function readHostDeviceKey(hostId: string): Promise<MobileDeviceKeyRecord | null> {
  if (Platform.OS === 'web') {
    return null
  }
  if (keyCache.has(hostId)) {
    return keyCache.get(hostId) ?? null
  }
  const inFlight = pendingLoads.get(hostId)
  if (inFlight) {
    return inFlight
  }
  const load = readPairingKeychainItem(storageKey(hostId), undefined, DEVICE_KEY_KEYCHAIN_OPTIONS)
    .then((raw) => {
      const record = parseRecord(raw)
      keyCache.set(hostId, record)
      return record
    })
    .finally(() => {
      pendingLoads.delete(hostId)
    })
  pendingLoads.set(hostId, load)
  return load
}

export async function readActiveHostDeviceKey(
  hostId: string
): Promise<ActiveMobileDeviceKeyRecord | null> {
  const record = await readHostDeviceKey(hostId)
  return record?.state === 'active' ? record : null
}

export async function getOrCreatePendingHostDeviceKey(
  hostId: string
): Promise<MobileDeviceKeyRecord | null> {
  if (Platform.OS === 'web') {
    return null
  }
  const existing = await readHostDeviceKey(hostId)
  if (existing) {
    return existing
  }
  const pair = generateMobileDeviceKeyPair()
  const pending: PendingMobileDeviceKeyRecord = {
    v: 1,
    state: 'pending',
    publicKeyB64: pair.publicKeyB64,
    secretKeyB64: pair.secretKeyB64
  }
  await writePairingKeychainItem(
    storageKey(hostId),
    JSON.stringify(pending),
    DEVICE_KEY_KEYCHAIN_OPTIONS
  )
  keyCache.set(hostId, pending)
  return pending
}

export async function activateHostDeviceKey(
  hostId: string,
  record: Pick<MobileDeviceKeyRecord, 'publicKeyB64' | 'secretKeyB64'>,
  deviceId: string
): Promise<ActiveMobileDeviceKeyRecord> {
  const active: ActiveMobileDeviceKeyRecord = {
    v: 1,
    state: 'active',
    publicKeyB64: record.publicKeyB64,
    secretKeyB64: record.secretKeyB64,
    deviceId
  }
  await writePairingKeychainItem(
    storageKey(hostId),
    JSON.stringify(active),
    DEVICE_KEY_KEYCHAIN_OPTIONS
  )
  keyCache.set(hostId, active)
  keyMutationListeners.forEach((listener) => listener(hostId))
  return active
}

export async function deleteHostDeviceKey(hostId: string): Promise<void> {
  keyCache.delete(hostId)
  keyMutationListeners.forEach((listener) => listener(hostId))
  if (Platform.OS === 'web') {
    await deleteReportedDeviceLabel(hostId)
    return
  }
  await deletePairingKeychainItem(storageKey(hostId))
  keyCache.set(hostId, null)
  await deleteReportedDeviceLabel(hostId)
}

export function evictHostDeviceKeyCache(hostId?: string): void {
  evictReportedDeviceLabelCache(hostId)
  if (hostId === undefined) {
    keyCache.clear()
  } else {
    keyCache.delete(hostId)
  }
}

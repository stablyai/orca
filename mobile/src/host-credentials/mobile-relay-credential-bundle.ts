import { Platform } from 'react-native'
import * as z from 'zod'
import type { DeviceCredentialInstalled } from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { MobileRelayPairingJournal } from '../pairing/mobile-relay-pairing-journal'
import {
  deletePairingKeychainItem,
  readPairingKeychainItem,
  writePairingKeychainItem
} from './pairing-keychain'
import {
  getHostCredentialWriteRevision,
  markHostCredentialWrite
} from './host-credential-write-revision'

// Serialize bundle writes/deletes/scrubs per host so post-auth token scrubbing cannot overwrite a concurrent resume rotation.
const bundleMutationQueues = new Map<string, Promise<void>>()
// Cache keychain lookups per host so startup warm-ups overlap with catalog loading instead of stalling supervisor start.
const bundleCache = new Map<string, MobileRelayCredentialBundle | null>()
const pendingBundleLoads = new Map<string, Promise<MobileRelayCredentialBundle | null>>()
// Dedicated cache generation (separate from host-credential-write-revision so deletion/eviction never invalidates cleanup guards).
const bundleCacheGeneration = new Map<string, number>()
let globalBundleCacheEpoch = 0

function currentCacheGeneration(hostId: string): number {
  return bundleCacheGeneration.get(hostId) ?? 0
}

function invalidateHostBundleCache(hostId: string): void {
  bundleCache.delete(hostId)
  bundleCacheGeneration.set(hostId, currentCacheGeneration(hostId) + 1)
}

function enqueueBundleMutation<T>(hostId: string, action: () => Promise<T>): Promise<T> {
  const previous = bundleMutationQueues.get(hostId) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(action)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  bundleMutationQueues.set(hostId, tail)
  void tail.finally(() => {
    if (bundleMutationQueues.get(hostId) === tail) {
      bundleMutationQueues.delete(hostId)
    }
  })
  return run
}

const Base64Url32ByteSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const ResumeCredentialSchema = z
  .object({
    token: Base64Url32ByteSchema,
    hash: Base64Url32ByteSchema,
    version: z.number().int().positive(),
    expiresAt: z.number().int().nonnegative()
  })
  .strict()

export const MobileRelayCredentialBundleSchema = z
  .object({
    v: z.literal(1),
    hostId: z.string().min(1),
    deviceToken: z.string().min(1),
    current: ResumeCredentialSchema,
    grace: ResumeCredentialSchema.optional(),
    pending: z
      .object({
        token: Base64Url32ByteSchema,
        hash: Base64Url32ByteSchema,
        reqId: z.string().min(1)
      })
      .strict()
      .optional(),
    invite: z
      .object({ token: Base64Url32ByteSchema, expiresAt: z.number().int().positive() })
      .strict()
      .optional()
  })
  .strict()

export type MobileRelayCredentialBundle = z.infer<typeof MobileRelayCredentialBundleSchema>

const RELAY_BUNDLE_KEYCHAIN_OPTIONS = { accessibility: 'after-first-unlock' } as const

function credentialKey(hostId: string): string {
  return `orca.mobile-relay.credentials.${hostId}`
}

export function promotePairingJournalCredential(args: {
  journal: MobileRelayPairingJournal
  installed: DeviceCredentialInstalled
}): MobileRelayCredentialBundle {
  const { journal, installed } = args
  if (
    installed.reqId !== journal.metadata.installReqId ||
    installed.authorizationMode !== journal.metadata.authorizationMode
  ) {
    throw new Error('relay credential install result does not match pairing journal')
  }
  return MobileRelayCredentialBundleSchema.parse({
    v: 1,
    hostId: journal.metadata.host.id,
    deviceToken: journal.secrets.deviceToken,
    current: {
      token: journal.secrets.pendingResumeToken,
      hash: journal.metadata.pendingResumeTokenHash,
      version: installed.currentVersion,
      expiresAt: installed.resumeExpiresAt
    }
  })
}

function waitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve, reject) => {
    const onAbort = (): void => {
      resolve(null)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(signal.aborted ? null : value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) {
          resolve(null)
          return
        }
        reject(error)
      }
    )
  })
}

async function readMobileRelayCredentialBundleUncached(
  hostId: string
): Promise<MobileRelayCredentialBundle | null> {
  const revisionBefore = getHostCredentialWriteRevision(hostId)
  const generationBefore = currentCacheGeneration(hostId)
  const epochBefore = globalBundleCacheEpoch
  const raw = await readPairingKeychainItem(
    credentialKey(hostId),
    undefined,
    RELAY_BUNDLE_KEYCHAIN_OPTIONS
  )
  let parsed: MobileRelayCredentialBundle | null = null
  if (raw !== null) {
    try {
      const result = MobileRelayCredentialBundleSchema.safeParse(JSON.parse(raw))
      parsed = result.success && result.data.hostId === hostId ? result.data : null
    } catch {
      parsed = null
    }
  }
  if (
    revisionBefore === getHostCredentialWriteRevision(hostId) &&
    generationBefore === currentCacheGeneration(hostId) &&
    epochBefore === globalBundleCacheEpoch
  ) {
    bundleCache.set(hostId, parsed)
  }
  return parsed
}

export async function readMobileRelayCredentialBundle(
  hostId: string,
  signal?: AbortSignal
): Promise<MobileRelayCredentialBundle | null> {
  requireNativeSecretStore()
  if (signal?.aborted) {
    return null
  }
  if (bundleCache.has(hostId)) {
    return bundleCache.get(hostId) ?? null
  }
  let inFlight = pendingBundleLoads.get(hostId)
  if (!inFlight) {
    inFlight = readMobileRelayCredentialBundleUncached(hostId).finally(() => {
      if (pendingBundleLoads.get(hostId) === inFlight) {
        pendingBundleLoads.delete(hostId)
      }
    })
    pendingBundleLoads.set(hostId, inFlight)
  }
  return waitWithAbort(inFlight, signal)
}

export async function writeMobileRelayCredentialBundle(
  bundle: MobileRelayCredentialBundle
): Promise<void> {
  requireNativeSecretStore()
  const validated = MobileRelayCredentialBundleSchema.parse(bundle)
  await enqueueBundleMutation(validated.hostId, async () => {
    markHostCredentialWrite(validated.hostId)
    invalidateHostBundleCache(validated.hostId)
    try {
      await writePairingKeychainItem(
        credentialKey(validated.hostId),
        JSON.stringify(validated),
        RELAY_BUNDLE_KEYCHAIN_OPTIONS
      )
      bundleCache.set(validated.hostId, validated)
    } catch (error) {
      // A partially committed Keychain write (e.g. SecureStore succeeded before generation commit failed)
      // must force the next read to re-check durable storage.
      invalidateHostBundleCache(validated.hostId)
      throw error
    }
  })
}

/** Updates only deviceToken against the latest persisted bundle so concurrent resume rotations are never rolled back. */
export async function scrubMobileRelayBundleDeviceToken(
  hostId: string,
  sentinel: string,
  shouldReplace: (currentToken: string) => boolean
): Promise<void> {
  if (Platform.OS === 'web') {
    return
  }
  await enqueueBundleMutation(hostId, async () => {
    const latest = await readMobileRelayCredentialBundleUncached(hostId)
    if (!latest || !shouldReplace(latest.deviceToken)) {
      return
    }
    const updated = MobileRelayCredentialBundleSchema.parse({ ...latest, deviceToken: sentinel })
    markHostCredentialWrite(hostId)
    invalidateHostBundleCache(hostId)
    try {
      await writePairingKeychainItem(
        credentialKey(hostId),
        JSON.stringify(updated),
        RELAY_BUNDLE_KEYCHAIN_OPTIONS
      )
      bundleCache.set(hostId, updated)
    } catch (error) {
      invalidateHostBundleCache(hostId)
      throw error
    }
  })
}

export async function deleteMobileRelayCredentialBundle(hostId: string): Promise<void> {
  if (Platform.OS === 'web') {
    return
  }
  await enqueueBundleMutation(hostId, async () => {
    // Do not call markHostCredentialWrite here: unpaired-host cleanup checks write revision to detect concurrent re-pairing.
    invalidateHostBundleCache(hostId)
    try {
      await deletePairingKeychainItem(credentialKey(hostId))
      bundleCache.set(hostId, null)
    } catch (error) {
      invalidateHostBundleCache(hostId)
      throw error
    }
  })
}

export function evictMobileRelayCredentialBundleCache(hostId?: string): void {
  if (hostId === undefined) {
    globalBundleCacheEpoch += 1
    bundleCache.clear()
    bundleCacheGeneration.clear()
  } else {
    invalidateHostBundleCache(hostId)
  }
}

function requireNativeSecretStore(): void {
  if (Platform.OS === 'web') {
    throw new Error('Orca Relay credentials require a native secret store')
  }
}

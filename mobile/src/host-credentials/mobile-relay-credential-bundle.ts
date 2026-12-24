import { Platform } from 'react-native'
import * as z from 'zod'
import type { DeviceCredentialInstalled } from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { MobileRelayPairingJournal } from '../pairing/mobile-relay-pairing-journal'
import {
  deletePairingKeychainItem,
  readPairingKeychainItem,
  writePairingKeychainItem
} from './pairing-keychain'
import { markHostCredentialWrite } from './host-credential-write-revision'

// Serialize bundle writes/deletes/scrubs per host so post-auth token scrubbing cannot overwrite a concurrent resume rotation.
const bundleMutationQueues = new Map<string, Promise<void>>()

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

export async function readMobileRelayCredentialBundle(
  hostId: string,
  signal?: AbortSignal
): Promise<MobileRelayCredentialBundle | null> {
  requireNativeSecretStore()
  const raw = await readPairingKeychainItem(
    credentialKey(hostId),
    signal,
    RELAY_BUNDLE_KEYCHAIN_OPTIONS
  )
  if (raw === null) {
    return null
  }
  try {
    const result = MobileRelayCredentialBundleSchema.safeParse(JSON.parse(raw))
    return result.success && result.data.hostId === hostId ? result.data : null
  } catch {
    return null
  }
}

export async function writeMobileRelayCredentialBundle(
  bundle: MobileRelayCredentialBundle
): Promise<void> {
  requireNativeSecretStore()
  const validated = MobileRelayCredentialBundleSchema.parse(bundle)
  await enqueueBundleMutation(validated.hostId, async () => {
    markHostCredentialWrite(validated.hostId)
    await writePairingKeychainItem(
      credentialKey(validated.hostId),
      JSON.stringify(validated),
      RELAY_BUNDLE_KEYCHAIN_OPTIONS
    )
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
    const latest = await readMobileRelayCredentialBundle(hostId)
    if (!latest || !shouldReplace(latest.deviceToken)) {
      return
    }
    const updated = MobileRelayCredentialBundleSchema.parse({ ...latest, deviceToken: sentinel })
    markHostCredentialWrite(hostId)
    await writePairingKeychainItem(
      credentialKey(hostId),
      JSON.stringify(updated),
      RELAY_BUNDLE_KEYCHAIN_OPTIONS
    )
  })
}

export async function deleteMobileRelayCredentialBundle(hostId: string): Promise<void> {
  if (Platform.OS === 'web') {
    return
  }
  await enqueueBundleMutation(hostId, async () => {
    await deletePairingKeychainItem(credentialKey(hostId))
  })
}

function requireNativeSecretStore(): void {
  if (Platform.OS === 'web') {
    throw new Error('Orca Relay credentials require a native secret store')
  }
}

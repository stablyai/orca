import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'
import { lazyZodSchema } from '../../../src/shared/schema/lazy-zod-schema'
import { notifySignInChange } from '../host-catalog/host-action'
import {
  deletePairingKeychainItem,
  readPairingKeychainItem,
  writePairingKeychainItem
} from '../host-credentials/pairing-keychain'

const KEYCHAIN_KEY = 'orca.phone-account'
// Without it the keychain is not read. iOS keeps the keychain after the app is deleted; a new install starts signed out.
const IN_USE_KEY = 'orca:phone-account-in-use'

/** A sign-in whose page is open. Stored, as the system may close the app under that page. */
const SignInAttempt = lazyZodSchema(() =>
  z.object({
    state: z.string(),
    nonce: z.string(),
    codeVerifier: z.string(),
    startedAt: z.number()
  })
)
export type SignInAttempt = z.infer<typeof SignInAttempt>

const PhoneSession = lazyZodSchema(() =>
  z.object({
    userId: z.string(),
    email: z.string(),
    accessToken: z.string(),
    refreshToken: z.string(),
    /** By this phone's clock, so one that is set wrong still refreshes in time. */
    refreshedAt: z.number(),
    accessTokenLifeMs: z.number(),
    /** This sign-in's own key pair: what a computer seals its pairing code to. */
    phoneKey: z.object({ publicKeyB64: z.string(), secretKeyB64: z.string() }),
    phonePass: z.object({ token: z.string(), expiresAt: z.number() }).optional()
  })
)
export type PhoneSession = z.infer<typeof PhoneSession>

const PhoneAccountRecord = lazyZodSchema(() =>
  z.object({
    session: PhoneSession.nullable(),
    attempt: SignInAttempt.nullable(),
    /** Refresh tokens of sign-ins that ended here and that the service has not heard of yet. */
    ended: z.array(z.string()),
    /** The phone lost what it had stored, so having no session says nothing about a sign-out. */
    lost: z.literal(true).optional()
  })
)
type PhoneAccountRecord = z.infer<typeof PhoneAccountRecord>

const EMPTY: PhoneAccountRecord = { session: null, attempt: null, ended: [] }

const LOST: PhoneAccountRecord = { ...EMPTY, lost: true }

async function read(): Promise<PhoneAccountRecord> {
  if ((await AsyncStorage.getItem(IN_USE_KEY)) === null) {
    return EMPTY
  }
  const raw = await readPairingKeychainItem(KEYCHAIN_KEY)
  if (raw === null) {
    return LOST
  }
  try {
    return PhoneAccountRecord.parse(JSON.parse(raw))
  } catch {
    // A parse error quotes what it read; keep it out of any log.
    return LOST
  }
}

async function write(record: PhoneAccountRecord): Promise<void> {
  if (record.session || record.attempt || record.ended.length > 0 || record.lost) {
    await writePairingKeychainItem(KEYCHAIN_KEY, JSON.stringify(record))
    // Last: set before a write that fails, it would bring back what an earlier install left there.
    await AsyncStorage.setItem(IN_USE_KEY, '1')
    return
  }
  await deletePairingKeychainItem(KEYCHAIN_KEY)
  await AsyncStorage.removeItem(IN_USE_KEY)
}

/** The phone's account as one keychain item, so a sign-in or a sign-out is stored whole or not at all. */
export class PhoneAccountStore {
  private record: PhoneAccountRecord | null = null
  private reading: Promise<boolean> | null = null
  private writes: Promise<void> = Promise.resolve()
  private stored: PhoneAccountRecord | null = null

  /** Empty until `load` has answered true. */
  get current(): PhoneAccountRecord {
    return this.record ?? EMPTY
  }

  signInKey(): string | null | undefined {
    const none = this.record && !this.record.lost ? null : undefined
    return this.current.session?.phoneKey.publicKeyB64 ?? none
  }

  /** False while the keychain can't be read, which says nothing about being signed in; ask again later. */
  load(): Promise<boolean> {
    if (this.record) {
      return Promise.resolve(true)
    }
    this.reading ??= read()
      .then(
        (record) => {
          this.record = record
          this.stored = record
          return true
        },
        () => false
      )
      .finally(() => {
        this.reading = null
      })
    return this.reading
  }

  /** Counts at once, stored or not: a sign-out holds on a phone that can't write. Rejects if it can't. */
  change(change: Partial<PhoneAccountRecord>): Promise<void> {
    // Only a new sign-in or a sign-out settles what was lost.
    const next = { ...this.current, ...change, ...('session' in change && { lost: undefined }) }
    const identity = next.session?.phoneKey.publicKeyB64 ?? null
    const changed = identity !== (this.current.session?.phoneKey.publicKeyB64 ?? null)
    if (changed) {
      notifySignInChange(identity)
    }
    this.record = next
    const written = this.writes.then(async () => {
      const was = this.stored?.session?.phoneKey.publicKeyB64 ?? null
      await write(next)
      this.stored = next
      if (this.record === next && (changed || was !== identity)) {
        notifySignInChange(identity)
      }
    })
    this.writes = written.catch(() => {})
    return written
  }

  /** Stores what an earlier change could not. */
  async settle(): Promise<void> {
    await this.writes
    if (this.stored !== this.record) {
      await this.change({})
    }
  }
}

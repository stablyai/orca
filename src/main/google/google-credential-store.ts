import { inCredentialFileOrder, credentialFileExists } from '../credentials/credential-file-io'
// This host's Google client and each Google account signed in on it, in Orca's encrypted credential
// files (an owner-only file where the OS keyring is missing, as for Linear). Never sent to Orca Cloud,
// a paired phone or an SSH target.
import { mkdir, readFile, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  GoogleClientConfigSchema,
  type GoogleClientConfig
} from '../../shared/google/google-client-config'
import {
  GOOGLE_SERVICE_CHOICES,
  GOOGLE_SERVICES,
  googleChoices,
  grantedGoogleChoices,
  hasGmailWriteScope
} from '#shared/google/google-scopes'
import { GOOGLE_HOST_COPY } from '#shared/host-copy/google-host-copy'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import { googleAccountWritten } from './google-connect-slot'
import { orcaUserDir } from '../credentials/orca-user-directory'

const ServiceReadinessSchema = lazyZodSchema(() =>
  z.object({
    service: z.enum(GOOGLE_SERVICES),
    state: z.enum(['ready', 'needs-permission', 'api-disabled', 'blocked-by-admin', 'error']),
    detail: z.string().optional(),
    enableUrl: z.string().optional()
  })
)

export const READ_ONLY_GMAIL_RECONNECT = {
  status: 'reconnect',
  reason: GOOGLE_HOST_COPY.googleReadOnlyGrantTooBroad,
  accessToken: null,
  refreshToken: null
} as const

const StoredGoogleAccountSchema = lazyZodSchema(() =>
  z.object({
    /** The account's key here (`--account`, and later a trigger rule's account). */
    email: z.string().min(1),
    /** Google's stable id for the account, which outlives an address change. */
    sub: z.string().min(1).optional(),
    /** The client this grant belongs to: a refresh must use it, whatever client is saved now. */
    client: z.object({ clientId: z.string().min(1), clientSecret: z.string().min(1) }),
    projectId: z.string().optional(),
    /** Null once Google ended the grant; the account stays listed for Reconnect. */
    refreshToken: z.string().min(1).nullable(),
    accessToken: z.string().min(1).nullable(),
    expiresAt: z.number(),
    grantedScopes: z.array(z.string()),
    /** What the person picked at Connect; a picked service Google didn't grant shows Needs permission. */
    choices: z.array(z.enum(GOOGLE_SERVICE_CHOICES)).optional(),
    status: z.enum(['connected', 'reconnect']),
    reason: z.string().optional(),
    /** Google's own words when it ended the grant. */
    googleError: z
      .object({
        error: z.string(),
        subtype: z.string().optional(),
        description: z.string().optional()
      })
      .optional(),
    services: z.array(ServiceReadinessSchema),
    checkedAt: z.number().optional(),
    connectedAt: z.number(),
    gmailReadOnly: z.literal(true).optional()
  })
)

export const GoogleAccountRecordSchema = lazyZodSchema(() =>
  StoredGoogleAccountSchema.transform(({ gmailReadOnly, ...record }) => {
    const choices = record.choices
    const inferred = grantedGoogleChoices(record.grantedScopes)
    const readOnly =
      gmailReadOnly ||
      choices?.includes('gmail-readonly') ||
      (!choices?.includes('gmail') && inferred.includes('gmail-readonly'))
    if (!readOnly) {
      return record
    }
    // An older host may have renewed the token without checking its Gmail access.
    return {
      ...record,
      choices: googleChoices(['gmail-readonly', ...(choices ?? inferred)]),
      ...(hasGmailWriteScope(record.grantedScopes) ? READ_ONLY_GMAIL_RECONNECT : {})
    }
  })
)

export type GoogleAccountRecord = z.infer<typeof GoogleAccountRecordSchema>

const googleDir = () => join(orcaUserDir(), 'google')
const clientPath = () => join(googleDir(), 'client.enc')
const accountsDir = () => join(googleDir(), 'accounts')
const defaultAccountPath = () => join(googleDir(), 'default-account.enc')
const accountPath = (email: string) =>
  join(accountsDir(), `${Buffer.from(email.toLowerCase()).toString('base64url')}.enc`)

type Read<T> = { value: T | null } | { unreadable: string }

const DAMAGED = 'The saved file is damaged.'

/** Only a missing or empty file is none; one this host can't decrypt or parse is reported, not thrown. */
async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  let raw: Buffer
  try {
    raw = await readFile(path)
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? { value: null }
      : { unreadable: DAMAGED }
  }
  try {
    const text = await readStoredCredentialToken('Google', raw)
    if (text === null) {
      return { value: null }
    }
    const parsed = schema.safeParse(JSON.parse(text))
    return parsed.success ? { value: parsed.data } : { unreadable: DAMAGED }
  } catch (error) {
    return { unreadable: error instanceof CredentialDecryptionError ? error.message : DAMAGED }
  }
}

const valueOf = <T>(read: Read<T>): T | null => ('value' in read ? read.value : null)

async function removeFile(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch {
    // Nothing saved.
  }
}

export async function saveImportedGoogleClient(config: GoogleClientConfig): Promise<void> {
  return inCredentialFileOrder(`${clientPath()}.mutation`, async () => {
    await mkdir(googleDir(), { recursive: true, mode: 0o700 })
    await writeEncryptedCredential('Google', clientPath(), JSON.stringify(config))
  })
}

/** The client new sign-ins use: the file imported on this host (one this host can't read is none; import it again). */
export async function resolveGoogleClient(): Promise<GoogleClientConfig | null> {
  return inCredentialFileOrder(`${clientPath()}.mutation`, async () =>
    valueOf(await readJson(clientPath(), GoogleClientConfigSchema))
  )
}

function sameGoogleGrant(before: GoogleAccountRecord, current: GoogleAccountRecord): boolean {
  return (
    before.connectedAt === current.connectedAt &&
    before.status === current.status &&
    before.client.clientId === current.client.clientId &&
    isDeepStrictEqual(before.choices, current.choices) &&
    isDeepStrictEqual(new Set(before.grantedScopes), new Set(current.grantedScopes))
  )
}

export function sameGoogleLogin(
  before: GoogleAccountRecord,
  current: GoogleAccountRecord
): boolean {
  return (
    before.refreshToken === current.refreshToken &&
    before.accessToken === current.accessToken &&
    sameGoogleGrant(before, current)
  )
}

/** A token refresh can finish during consent, but a removal or a different grant wins. */
export function saveGoogleSignIn(
  record: GoogleAccountRecord,
  previous: GoogleAccountRecord | null,
  signal: AbortSignal
): Promise<boolean> {
  return storeGoogleAccount(
    record,
    (current) => (previous ? !!current && sameGoogleGrant(previous, current) : current === null),
    signal
  )
}

export async function saveGoogleAccount(
  record: GoogleAccountRecord,
  expected?: GoogleAccountRecord
): Promise<void> {
  await storeGoogleAccount(
    record,
    expected && ((current) => !!current && sameGoogleLogin(expected, current))
  )
}

export async function saveGoogleReadiness(
  expected: GoogleAccountRecord,
  services: GoogleAccountRecord['services'],
  checkedAt = expected.checkedAt
): Promise<void> {
  await storeGoogleAccount({ ...expected, services, checkedAt }, (current) =>
    isDeepStrictEqual(current, expected)
  )
}

async function storeGoogleAccount(
  record: GoogleAccountRecord,
  matches?: (current: GoogleAccountRecord | null) => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  const saved = await inCredentialFileOrder(`${accountsDir()}.mutation`, async () => {
    signal?.throwIfAborted()
    if (matches) {
      const current = valueOf(await readJson(accountPath(record.email), GoogleAccountRecordSchema))
      if (!matches(current)) {
        return false
      }
    }
    await writeGoogleAccount(record, signal)
    return true
  })
  if (saved) {
    googleAccountWritten()
  }
  return saved
}

async function writeGoogleAccount(
  record: GoogleAccountRecord,
  signal?: AbortSignal
): Promise<void> {
  await mkdir(accountsDir(), { recursive: true, mode: 0o700 })
  const stored = record.choices?.includes('gmail-readonly')
    ? {
        ...record,
        choices: record.choices.filter((choice) => choice !== 'gmail-readonly'),
        gmailReadOnly: true
      }
    : record
  await writeEncryptedCredential(
    'Google',
    accountPath(record.email),
    JSON.stringify(stored),
    signal
  )
}

/** The saved account; null when there is none or this host can't read it, so a new sign-in replaces it. */
export async function readGoogleAccount(email: string): Promise<GoogleAccountRecord | null> {
  return inCredentialFileOrder(`${accountsDir()}.mutation`, async () =>
    valueOf(await readJson(accountPath(email), GoogleAccountRecordSchema))
  )
}

/** A grant too broad to use is still revocable. Only a provider refusal confirms an ended grant. */
export async function readGoogleGrantForRevocation(
  email: string
): Promise<{ token: string } | { ended: boolean }> {
  return inCredentialFileOrder(`${accountsDir()}.mutation`, async () => {
    const record = valueOf(await readJson(accountPath(email), StoredGoogleAccountSchema))
    const token = record?.refreshToken ?? record?.accessToken
    return token ? { token } : { ended: !!record?.googleError }
  })
}

/** Each saved account, or why this host can't read it (named from its file). */
export type GoogleAccountEntry =
  | { email: string; record: GoogleAccountRecord }
  | { email: string; unreadable: string }

export async function listGoogleAccounts(): Promise<GoogleAccountEntry[]> {
  return inCredentialFileOrder(`${accountsDir()}.mutation`, listAccounts)
}

async function listAccounts(): Promise<GoogleAccountEntry[]> {
  let names: string[]
  try {
    names = await readdir(accountsDir())
  } catch {
    return []
  }
  const entries = await Promise.all(
    names
      .filter((name) => name.endsWith('.enc'))
      .map(async (name): Promise<GoogleAccountEntry[]> => {
        const email = Buffer.from(name.slice(0, -'.enc'.length), 'base64url').toString('utf-8')
        const read = await readJson(join(accountsDir(), name), GoogleAccountRecordSchema)
        if ('unreadable' in read) {
          return [{ email, unreadable: read.unreadable }]
        }
        return read.value ? [{ email: read.value.email, record: read.value }] : []
      })
  )
  return entries.flat().sort((a, b) => connectedAt(a) - connectedAt(b))
}

const connectedAt = (entry: GoogleAccountEntry) =>
  'record' in entry ? entry.record.connectedAt : Number.MAX_SAFE_INTEGER

export async function hasGoogleAccount(email: string): Promise<boolean> {
  return inCredentialFileOrder(`${accountsDir()}.mutation`, () =>
    credentialFileExists(accountPath(email))
  )
}

export async function removeGoogleAccount(email: string): Promise<void> {
  return inCredentialFileOrder(`${accountsDir()}.mutation`, async () => {
    await removeFile(accountPath(email))
  }).then(googleAccountWritten)
}

const DefaultAccountSchema = lazyZodSchema(() => z.object({ email: z.string().min(1) }))

export type GoogleDefaultAccount =
  | { email: string | null }
  | { unreadable: string; accounts: string[] }

/**
 * The account calls and triggers without `--account` use. A host without a saved pick (the first
 * sign-in, an upgrade, or its default removed) takes the oldest and keeps it, so a later sign-in or
 * reconnect never moves it. A pick this host can't read stands in for no account but the only one.
 */
export async function readGoogleDefaultAccount(): Promise<GoogleDefaultAccount> {
  return inCredentialFileOrder(`${accountsDir()}.mutation`, async () => {
    const emails = (await listAccounts()).map((entry) => entry.email)
    const read = await readJson(defaultAccountPath(), DefaultAccountSchema)
    if ('unreadable' in read) {
      // Kept on disk for when this host can read it again (Keychain denied).
      return emails.length > 1
        ? { unreadable: read.unreadable, accounts: emails }
        : { email: emails[0] ?? null }
    }
    const saved = read.value?.email.toLowerCase()
    const picked = emails.find((email) => email.toLowerCase() === saved) ?? emails[0] ?? null
    if (picked && picked.toLowerCase() !== saved) {
      await writeEncryptedCredential(
        'Google',
        defaultAccountPath(),
        JSON.stringify({ email: picked })
      )
    }
    return { email: picked }
  })
}

/** The default for status and rules: none while a saved pick can't be read and several accounts are here. */
export async function resolveGoogleDefaultAccount(): Promise<string | null> {
  const read = await readGoogleDefaultAccount()
  return 'email' in read ? read.email : null
}

export async function saveGoogleDefaultAccount(email: string): Promise<string> {
  return inCredentialFileOrder(`${accountsDir()}.mutation`, async () => {
    const picked = (await listAccounts()).find(
      (entry) => entry.email.toLowerCase() === email.toLowerCase()
    )
    if (!picked) {
      throw new Error(`${email} isn't connected on this computer.`)
    }
    await mkdir(googleDir(), { recursive: true, mode: 0o700 })
    await writeEncryptedCredential(
      'Google',
      defaultAccountPath(),
      JSON.stringify({ email: picked.email })
    )
    return picked.email
  })
}

// One sealed entry of a bot's tool credentials: the whole entry, bound to the bot folder and id it
// belongs to, so editing the credentials file can't re-point a value or move it to another tool or bot.
import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { getSecretStore, hasSecretStore } from '../../shared/secure-storage/secret-store'

const ENVELOPE_PATTERN = /^(?:sealed|plain):[A-Za-z0-9+/=]*$/
const Headers = lazyZodSchema(() => z.record(z.string(), z.string()))
const HomeRevision = lazyZodSchema(() => z.number().int().nonnegative().optional())
export const Entry = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('headers'),
      url: z.string(),
      headers: Headers,
      homeRevision: HomeRevision
    }),
    z.object({
      kind: z.literal('source'),
      url: z.string(),
      source: z.string(),
      headers: Headers,
      homeRevision: HomeRevision
    }),
    z.object({
      kind: z.literal('oauth'),
      url: z.string(),
      grant: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
      // Parsed on its own: an unreadable sign-in is one to make again, never a missing tool.
      record: z.unknown(),
      homeRevision: HomeRevision
    })
  ])
)
export type Entry = z.infer<typeof Entry>
/** What one envelope seals: the whole entry with the folder and id it belongs to. */
const SealedEntry = lazyZodSchema(() =>
  z.object({ folder: z.string(), id: z.string(), entry: Entry })
)
const OlderLayout = lazyZodSchema(() =>
  z.looseObject({ credentials: z.record(z.string(), z.unknown()) })
)
const CredentialsFile = lazyZodSchema(() =>
  z.object({
    version: z.literal(2),
    credentials: z.record(z.string(), z.unknown()),
    olderLayout: OlderLayout.optional()
  })
)
export type OlderCredentialsLayout = z.infer<typeof OlderLayout>
/** An entry as read: its envelope, kept as written, and what it holds, null when it doesn't open here. */
export type Slot = { envelope: string; entry: Entry | null }
export type Stored = Record<string, Slot>
export type StoredFile = {
  stored: Stored
  /** Non-envelope entries in a v2 file, never opened and kept untouched on disk. */
  unparsedEnvelopes: Record<string, unknown>
  /** Older-layout payload, never opened and kept untouched on disk. */
  olderLayout: OlderCredentialsLayout | null
}

export class BotToolHomeMovedError extends Error {
  constructor() {
    super('This bot home moved. Reopen its tools from Bot settings.')
  }
}

const canSeal = (): boolean => hasSecretStore() && getSecretStore().isEncryptionAvailable()

function seal(value: string): string {
  if (canSeal()) {
    return `sealed:${getSecretStore().encryptString(value).toString('base64')}`
  }
  // No OS keyring: owner-only plaintext, which holds no saved secret (see refuseUnsealedSecrets).
  return `plain:${Buffer.from(value, 'utf8').toString('base64')}`
}

/** An envelope's text; a `plain:` one only where nothing can be sealed, since anyone can write one. */
function unseal(envelope: string): string {
  const [kind, payload = ''] = envelope.split(':', 2)
  const bytes = Buffer.from(payload, 'base64')
  if (kind !== 'plain') {
    return getSecretStore().decryptString(bytes)
  }
  if (canSeal()) {
    throw new Error('unsealed credential on a host that seals')
  }
  return bytes.toString('utf8')
}

/** Without an OS keyring a sealed value would sit in plaintext the bot's agent can read: refuse it. */
export function refuseUnsealedSecrets(hasSecret: boolean): void {
  if (hasSecret && !canSeal()) {
    throw new Error(
      'Orca can’t lock saved tool values on this computer because it has no system keyring, so it won’t save them.'
    )
  }
}

export function sealEntry(
  folder: string,
  id: string,
  entry: Entry,
  homeRevision = entry.homeRevision
): Slot {
  const bound = homeRevision === undefined ? entry : { ...entry, homeRevision }
  return {
    envelope: seal(JSON.stringify({ folder: resolve(folder), id, entry: bound })),
    entry: bound
  }
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function retiredBotToolHome(text: string | null): string | null {
  const value = text === null ? null : parseJson(text)
  if (!value || typeof value !== 'object' || !('movedTo' in value)) {
    return null
  }
  if (
    'version' in value &&
    value.version === 2 &&
    'credentials' in value &&
    value.credentials &&
    typeof value.credentials === 'object' &&
    !Array.isArray(value.credentials) &&
    Object.keys(value.credentials).length === 0 &&
    Object.keys(value).length === 3 &&
    typeof value.movedTo === 'string' &&
    isAbsolute(value.movedTo)
  ) {
    return value.movedTo
  }
  throw new Error('The retired tool home record is invalid; recovery needs review.')
}

/**
 * The file's envelopes, still sealed, plus any older-layout or non-envelope entries kept untouched
 * on disk. A file in the older layout, with plaintext addresses beside separately sealed values,
 * is never opened: nothing vouches for its addresses, so its tools need signing in again.
 */
function parseCredentialsFile(text: string | null): {
  envelopes: Record<string, string>
  unparsedEnvelopes: Record<string, unknown>
  olderLayout: OlderCredentialsLayout | null
} {
  if (text === null) {
    return { envelopes: {}, unparsedEnvelopes: {}, olderLayout: null }
  }
  const json = parseJson(text)
  if (json && typeof json === 'object' && 'movedTo' in json) {
    throw new BotToolHomeMovedError()
  }
  const parsed = CredentialsFile.safeParse(json)
  if (parsed.success) {
    const envelopes: Record<string, string> = {}
    const unparsedEnvelopes: Record<string, unknown> = {}
    for (const [id, value] of Object.entries(parsed.data.credentials)) {
      if (typeof value === 'string' && ENVELOPE_PATTERN.test(value)) {
        envelopes[id] = value
      } else {
        unparsedEnvelopes[id] = value
      }
    }
    if (Object.keys(unparsedEnvelopes).length > 0) {
      warnOnce(text, '[bot-tool-credentials] ignored a credential that does not open for its tool')
    }
    const olderLayout =
      parsed.data.olderLayout && Object.keys(parsed.data.olderLayout.credentials).length > 0
        ? parsed.data.olderLayout
        : null
    return { envelopes, unparsedEnvelopes, olderLayout }
  }
  const older = OlderLayout.safeParse(json)
  if (older.success) {
    warnOnce(text, '[bot-tool-credentials] ignored credentials saved in the older layout')
    const olderLayout = Object.keys(older.data.credentials).length > 0 ? older.data : null
    return { envelopes: {}, unparsedEnvelopes: {}, olderLayout }
  }
  throw new BotFailureError('toolCredentialsUnreadable')
}

export function parseEnvelopes(text: string | null): Record<string, string> {
  const { envelopes, unparsedEnvelopes, olderLayout } = parseCredentialsFile(text)
  if (olderLayout || Object.keys(unparsedEnvelopes).length > 0) {
    throw new Error('Unrecognized saved tools prevent a safe home move; recovery needs review.')
  }
  return envelopes
}

/** The file's entries, each opened the first time it is read: most reads and writes touch one. */
export function parseStoredFile(folder: string, text: string | null): StoredFile {
  const { envelopes, unparsedEnvelopes, olderLayout } = parseCredentialsFile(text)
  const stored = Object.fromEntries(
    Object.entries(envelopes).map(([id, envelope]) => {
      let opened: Entry | null | undefined
      const slot = {
        envelope,
        get entry() {
          return opened === undefined ? (opened = openEntry(folder, id, envelope)) : opened
        }
      }
      return [id, slot]
    })
  )
  return { stored, unparsedEnvelopes, olderLayout }
}

/** The file text to write, or null when no entries (readable or preserved) remain. */
export function serializeStoredFile(file: StoredFile): string | null {
  const hasEnvelopes = Object.keys(file.stored).length > 0
  const hasUnparsed = Object.keys(file.unparsedEnvelopes).length > 0
  if (!hasEnvelopes && !hasUnparsed) {
    return file.olderLayout ? `${JSON.stringify(file.olderLayout, null, 2)}\n` : null
  }
  const credentials: Record<string, unknown> = {
    ...file.unparsedEnvelopes,
    ...Object.fromEntries(Object.entries(file.stored).map(([id, slot]) => [id, slot.envelope]))
  }
  const payload = file.olderLayout
    ? { version: 2, credentials, olderLayout: file.olderLayout }
    : { version: 2, credentials }
  return `${JSON.stringify(payload, null, 2)}\n`
}

/** The entry an envelope holds, only when it was sealed for this folder and id. */
export function openEntry(folder: string, id: string, envelope: string): Entry | null {
  try {
    const opened = SealedEntry.safeParse(JSON.parse(unseal(envelope)))
    if (opened.success && opened.data.folder === resolve(folder) && opened.data.id === id) {
      return opened.data.entry
    }
  } catch {
    // Unreadable here, below.
  }
  warnOnce(envelope, '[bot-tool-credentials] ignored a credential that does not open for its tool')
  return null
}

// Reads repeat on every tools check; one line per ignored file or entry is enough.
const warned = new Set<string>()
export function warnOnce(key: string, message: string): void {
  if (!warned.has(key)) {
    warned.add(key)
    console.warn(message)
  }
}

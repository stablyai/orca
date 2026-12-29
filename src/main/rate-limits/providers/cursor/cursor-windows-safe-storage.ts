import { pbkdf2 } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  cookieEncryptionVersion,
  decryptChromiumEncryptedValue
} from '../../../browser/cookies/sources/browser-cookie-decryption'
import type { EncryptionKeyResult } from '../../../browser/cookies/sources/chromium-encryption-key-contract'
import { secretServiceProcessEnvironment } from '../../../linux-secret-service/session-bus-environment'
import {
  execSecurityCommand,
  isKeychainNotFoundError,
  probeMacKeychainSilentAccess
} from '../../../macos-keychain/generic-password'
import { readChromiumLocalStateDpapiKey } from '../../../windows-dpapi/chromium-local-state-key'
import { createLatestBlobDpapiUnprotect } from '../../../windows-dpapi/current-user-unprotect'
import { CursorKeychainPrompt } from './cursor-keychain-prompt'

// Cursor 3.x encrypts IDE tokens at rest as this prefix + base64 safeStorage (os_crypt) output.
const SAFE_STORAGE_PREFIX = 'cursor-safe-storage:v1:'
const IDE_KEY_ERROR = 'Unable to read the Cursor IDE encryption key'
const CURSOR_KEYCHAIN_SERVICE = 'Cursor Safe Storage'
const PBKDF2_SALT = 'saltysalt'
const PBKDF2_KEY_LENGTH = 16
const pbkdf2Async = promisify(pbkdf2)

type CursorIdeTokenRead =
  | { status: 'ok'; token: string }
  | { status: 'undecryptable' }
  | { status: 'error'; error: string }

type CachedKeyLookup = {
  platform: NodeJS.Platform
  promise: Promise<EncryptionKeyResult | null>
  settled: boolean
  failed: boolean
  interactive: boolean
  sequence?: number
  timedOut?: boolean
  promptRequired?: boolean
}

type MacCursorKeyMode = { interactive: false } | { interactive: true; signal: AbortSignal }

type SafeStorageKeyLookupRequest =
  | { platform: 'darwin'; mode: MacCursorKeyMode }
  | { platform: 'linux'; retryError: boolean }

type SafeStorageKeyFetchResult = {
  key: EncryptionKeyResult | null
  promptRequired?: boolean
}

// Separate from the cursor-agent cache so the two blobs don't evict each other every poll.
const unwrapLocalStateKey = createLatestBlobDpapiUnprotect()
const unprotectCliAuthBlob = createLatestBlobDpapiUnprotect()
const dpapiFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    dpapi: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/)
  })
)
const DPAPI_ERROR = 'Unable to decrypt the Cursor CLI login'

let cachedNonWindowsKey: CachedKeyLookup | null = null
let linuxPeanutsKeyPromise: Promise<EncryptionKeyResult> | null = null

export async function readCursorWindowsDpapiSecret(
  authPath: string
): Promise<
  { status: 'missing' } | { status: 'error'; error: string } | { status: 'ok'; secret: string }
> {
  let blob: string
  try {
    const parsed = dpapiFileSchema.safeParse(
      JSON.parse(await readFile(join(dirname(authPath), 'auth.dpapi'), 'utf8'))
    )
    if (!parsed.success) {
      return { status: 'missing' }
    }
    blob = parsed.data.dpapi
  } catch {
    return { status: 'missing' }
  }
  let plaintext: Buffer | null
  try {
    plaintext = await unprotectCliAuthBlob(blob)
  } catch {
    return { status: 'error', error: DPAPI_ERROR }
  }
  return plaintext
    ? { status: 'ok', secret: plaintext.toString('utf8') }
    : { status: 'error', error: DPAPI_ERROR }
}

function getLinuxV10PeanutsKey(): Promise<EncryptionKeyResult> {
  linuxPeanutsKeyPromise ??= pbkdf2Async('peanuts', PBKDF2_SALT, 1, PBKDF2_KEY_LENGTH, 'sha1').then(
    (v10) => ({ mode: 'aes-128-cbc', keysByVersion: { v10 } })
  )
  return linuxPeanutsKeyPromise
}

async function readMacCursorKey(mode: MacCursorKeyMode): Promise<SafeStorageKeyFetchResult> {
  if (!mode.interactive) {
    const access = await probeMacKeychainSilentAccess(CURSOR_KEYCHAIN_SERVICE)
    if (access === 'absent') {
      return { key: null }
    }
    if (access !== 'allowed') {
      return { key: null, promptRequired: true }
    }
  }
  try {
    // Omit `-a` so both "Cursor" and "Cursor Key" Keychain account spellings match.
    const args = ['find-generic-password', '-s', CURSOR_KEYCHAIN_SERVICE, '-w']
    // Interactive approval must stay alive until answered or aborted so "Always Allow" persists.
    const commandOptions = mode.interactive ? { timeoutMs: null, signal: mode.signal } : undefined
    const { stdout } = await execSecurityCommand(args, undefined, commandOptions)
    const password = stdout.trim()
    if (!password) {
      return { key: null }
    }
    const v10 = await pbkdf2Async(password, PBKDF2_SALT, 1003, PBKDF2_KEY_LENGTH, 'sha1')
    return { key: { mode: 'aes-128-cbc', keysByVersion: { v10 } } }
  } catch (error) {
    if (isKeychainNotFoundError(error)) {
      return { key: null }
    }
    throw error
  }
}

async function readLinuxCursorSafeStorageV11Key(): Promise<EncryptionKeyResult | null> {
  const env = await secretServiceProcessEnvironment()
  // Use read-only `search` (never `lookup`) so locked keyrings never pop unlock dialogs on background polls.
  const lookups: readonly (readonly string[])[] = [
    ['search', 'application', 'cursor'],
    ['search', 'application', 'Cursor'],
    ['search', 'service', CURSOR_KEYCHAIN_SERVICE]
  ]
  for (const args of lookups) {
    try {
      const result = await runProcess({
        program: 'secret-tool',
        args,
        env,
        timeoutMs: 5_000,
        maxOutputBytes: 64 * 1024
      })
      if (result.code !== 0 || result.timedOut || result.signal || result.outputTruncated) {
        continue
      }
      const password = /^secret = (.*)$/m.exec(result.stdout)?.[1]
      if (password) {
        const v11 = await pbkdf2Async(password, PBKDF2_SALT, 1, PBKDF2_KEY_LENGTH, 'sha1')
        return { mode: 'aes-128-cbc', keysByVersion: { v11 } }
      }
    } catch {
      // Missing secret-tool or spawn failure falls through to error result below.
      return null
    }
  }
  return null
}

function readCachedSafeStorageKey(
  request: SafeStorageKeyLookupRequest
): Promise<EncryptionKeyResult | null> {
  const interactive = request.platform === 'darwin' && request.mode.interactive
  const shouldRetry =
    request.platform === 'linux' &&
    request.retryError &&
    cachedNonWindowsKey?.settled === true &&
    cachedNonWindowsKey.failed
  if (!interactive && cachedNonWindowsKey?.platform === request.platform && !shouldRetry) {
    if (cachedNonWindowsKey.interactive && !cachedNonWindowsKey.settled) {
      return Promise.resolve(null)
    }
    return cachedNonWindowsKey.promise
  }
  const fetchKey: Promise<SafeStorageKeyFetchResult> =
    request.platform === 'darwin'
      ? readMacCursorKey(request.mode)
      : readLinuxCursorSafeStorageV11Key().then((key) => ({ key }))
  const entry: CachedKeyLookup = {
    platform: request.platform,
    interactive,
    settled: false,
    failed: false,
    promise: fetchKey.then(
      (result) => {
        entry.sequence = ++CursorKeychainPrompt.sequence
        entry.settled = true
        entry.promptRequired = result.promptRequired === true
        entry.failed = result.key === null
        return result.key
      },
      (error) => {
        entry.sequence = ++CursorKeychainPrompt.sequence
        entry.timedOut = error?.code === 'ETIMEDOUT'
        entry.settled = true
        entry.failed = true
        return null
      }
    )
  }
  cachedNonWindowsKey = entry
  return entry.promise
}

export function resetCursorSafeStorageCacheForTests(): void {
  cachedNonWindowsKey = null
}

// Local State sits in Cursor's userData, three levels above User/globalStorage/state.vscdb.
export async function decodeCursorIdeToken(
  stored: string,
  desktopStateDbPath: string,
  retryKeyError = false,
  prompt?: CursorKeychainPrompt
): Promise<CursorIdeTokenRead> {
  if (!stored.startsWith(SAFE_STORAGE_PREFIX)) {
    return { status: 'ok', token: stored }
  }
  const encrypted = Buffer.from(stored.slice(SAFE_STORAGE_PREFIX.length), 'base64')
  const version = cookieEncryptionVersion(encrypted)
  if (!version) {
    return { status: 'undecryptable' }
  }

  if (process.platform === 'win32') {
    const localStateKey = await readChromiumLocalStateDpapiKey(
      join(dirname(dirname(dirname(desktopStateDbPath))), 'Local State')
    )
    if (localStateKey.status !== 'ok') {
      return { status: 'undecryptable' }
    }
    let key: Buffer | null
    try {
      key = await unwrapLocalStateKey(localStateKey.wrappedKey)
    } catch {
      return { status: 'error', error: IDE_KEY_ERROR }
    }
    const plaintext = key && decryptChromiumEncryptedValue(encrypted, { mode: 'aes-256-gcm', key })
    return plaintext
      ? { status: 'ok', token: plaintext.toString('utf-8') }
      : { status: 'undecryptable' }
  }

  if (process.platform === 'linux') {
    if (version === 'v10') {
      const plaintext = decryptChromiumEncryptedValue(encrypted, await getLinuxV10PeanutsKey())
      return plaintext
        ? { status: 'ok', token: plaintext.toString('utf-8') }
        : { status: 'undecryptable' }
    }
    if (version !== 'v11') {
      return { status: 'undecryptable' }
    }
    return decryptWithCachedPlatformKey(encrypted, 'linux', retryKeyError)
  }

  if (process.platform === 'darwin') {
    if (version !== 'v10') {
      return { status: 'undecryptable' }
    }
    return decryptWithCachedPlatformKey(encrypted, 'darwin', false, prompt)
  }

  return { status: 'undecryptable' }
}

async function decryptWithCachedPlatformKey(
  encrypted: Buffer,
  platform: 'darwin' | 'linux',
  retryKeyError: boolean,
  click?: CursorKeychainPrompt
): Promise<CursorIdeTokenRead> {
  const entry = cachedNonWindowsKey
  let keyResult = await (click
    ? entry?.promise
    : readCachedSafeStorageKey(
        platform === 'darwin'
          ? { platform: 'darwin', mode: { interactive: false } }
          : { platform: 'linux', retryError: retryKeyError }
      ))
  let plaintext = keyResult && decryptChromiumEncryptedValue(encrypted, keyResult)
  const backgroundBlocked = !entry?.interactive && (entry?.timedOut || entry?.promptRequired)
  if (
    platform === 'darwin' &&
    click &&
    !plaintext &&
    ((entry?.sequence ?? 0) <= click.sequence || backgroundBlocked)
  ) {
    if (entry !== cachedNonWindowsKey) {
      keyResult = await cachedNonWindowsKey?.promise
    } else if (!click.signal.aborted) {
      keyResult = await readCachedSafeStorageKey({
        platform: 'darwin',
        mode: { interactive: true, signal: click.signal }
      })
    }
    plaintext = keyResult && decryptChromiumEncryptedValue(encrypted, keyResult)
  }
  if (!keyResult) {
    return { status: 'error', error: IDE_KEY_ERROR }
  }
  // On explicit refresh, retry key lookup once if Cursor rotated its Safe Storage key.
  if (!plaintext && retryKeyError && platform === 'linux') {
    cachedNonWindowsKey = null
    keyResult = await readCachedSafeStorageKey({ platform: 'linux', retryError: true })
    if (!keyResult) {
      return { status: 'error', error: IDE_KEY_ERROR }
    }
    plaintext = decryptChromiumEncryptedValue(encrypted, keyResult)
  }
  return plaintext
    ? { status: 'ok', token: plaintext.toString('utf-8') }
    : { status: 'undecryptable' }
}

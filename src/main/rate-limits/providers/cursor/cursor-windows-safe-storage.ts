import { pbkdf2 } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { decryptChromiumEncryptedValue as DecryptChromiumEncryptedValue } from '../../../browser/cookies/sources/browser-cookie-decryption'
import type { EncryptionKeyResult } from '../../../browser/cookies/sources/chromium-encryption-key-contract'
import { secretServiceProcessEnvironment } from '../../../linux-secret-service/session-bus-environment'
import {
  execSecurityCommand,
  isKeychainNotFoundError,
  waitForSharedKeychainRead
} from '../../../macos-keychain/generic-password'
import { readChromiumLocalStateDpapiKey } from '../../../windows-dpapi/chromium-local-state-key'
import { createLatestBlobDpapiUnprotect } from '../../../windows-dpapi/current-user-unprotect'
import { isCursorKeychainAllowed, rememberCursorKeychainAllowed } from './cursor-keychain-consent'
import { CursorKeychainPrompt } from './cursor-keychain-prompt'

// Cursor 3.x encrypts IDE tokens at rest as this prefix + base64 safeStorage (os_crypt) output.
const SAFE_STORAGE_PREFIX = 'cursor-safe-storage:v1:'
const IDE_KEY_ERROR = 'Unable to read the Cursor IDE encryption key'
const CURSOR_KEYCHAIN_SERVICE = 'Cursor Safe Storage'
// `security` exits with this when macOS can't show a question, such as before login.
const KEYCHAIN_INTERACTION_NOT_ALLOWED = 36
// macOS saves "Always Allow" only if `security` still runs when the person answers.
const MAC_KEY_ANSWER_TIMEOUT_MS = 10 * 60_000
const PBKDF2_SALT = 'saltysalt'
const PBKDF2_KEY_LENGTH = 16
const pbkdf2Async = promisify(pbkdf2)

type CursorIdeTokenRead =
  | { status: 'ok'; token: string }
  | { status: 'undecryptable' }
  | { status: 'needs-permission' }
  | { status: 'error'; error: string }

type CachedKeyLookup = {
  platform: NodeJS.Platform
  promise: Promise<EncryptionKeyResult | null>
  settled: boolean
  failed: boolean
  /** A person asked for this read, so its answer decides later background reads. */
  asked: boolean
  sequence: number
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

async function readMacCursorKey(): Promise<EncryptionKeyResult | null> {
  try {
    // Omit `-a` so both "Cursor" and "Cursor Key" Keychain account spellings match.
    const args = ['find-generic-password', '-s', CURSOR_KEYCHAIN_SERVICE, '-w']
    const { stdout } = await execSecurityCommand(args, undefined, MAC_KEY_ANSWER_TIMEOUT_MS)
    const password = stdout.trim()
    if (!password) {
      return null
    }
    const v10 = await pbkdf2Async(password, PBKDF2_SALT, 1003, PBKDF2_KEY_LENGTH, 'sha1')
    return { mode: 'aes-128-cbc', keysByVersion: { v10 } }
  } catch (error) {
    if (isKeychainNotFoundError(error)) {
      return null
    }
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== KEYCHAIN_INTERACTION_NOT_ALLOWED) {
      rememberCursorKeychainAllowed(false)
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
  platform: 'darwin' | 'linux',
  retryError: boolean,
  asked: boolean
): Promise<EncryptionKeyResult | null> {
  const shouldRetry =
    retryError && cachedNonWindowsKey?.settled === true && cachedNonWindowsKey.failed
  if (cachedNonWindowsKey?.platform === platform && !shouldRetry) {
    return cachedNonWindowsKey.promise
  }
  return startSafeStorageKeyRead(platform, asked)
}

function startSafeStorageKeyRead(
  platform: 'darwin' | 'linux',
  asked: boolean
): Promise<EncryptionKeyResult | null> {
  const fetchKey = platform === 'darwin' ? readMacCursorKey() : readLinuxCursorSafeStorageV11Key()
  const entry: CachedKeyLookup = {
    platform,
    sequence: Infinity,
    settled: false,
    failed: false,
    asked,
    promise: fetchKey.then(
      (result) => {
        entry.sequence = ++CursorKeychainPrompt.sequence
        entry.settled = true
        entry.failed = result === null
        if (platform === 'darwin' && result && entry.asked) {
          rememberCursorKeychainAllowed(true)
        }
        return result
      },
      () => {
        entry.sequence = ++CursorKeychainPrompt.sequence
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
  prompt?: CursorKeychainPrompt,
  asked = prompt !== undefined
): Promise<CursorIdeTokenRead> {
  if (!stored.startsWith(SAFE_STORAGE_PREFIX)) {
    return { status: 'ok', token: stored }
  }
  const { cookieEncryptionVersion, decryptChromiumEncryptedValue } =
    await import('../../../browser/cookies/sources/browser-cookie-decryption')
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
    return decryptWithCachedPlatformKey(
      encrypted,
      'linux',
      retryKeyError,
      asked,
      decryptChromiumEncryptedValue
    )
  }

  if (process.platform === 'darwin') {
    if (version !== 'v10') {
      return { status: 'undecryptable' }
    }
    return decryptWithCachedPlatformKey(
      encrypted,
      'darwin',
      false,
      asked,
      decryptChromiumEncryptedValue,
      prompt
    )
  }

  return { status: 'undecryptable' }
}

async function decryptWithCachedPlatformKey(
  encrypted: Buffer,
  platform: 'darwin' | 'linux',
  retryKeyError: boolean,
  asked: boolean,
  decryptChromiumEncryptedValue: typeof DecryptChromiumEncryptedValue,
  click?: CursorKeychainPrompt
): Promise<CursorIdeTokenRead> {
  if (platform === 'darwin') {
    if (asked && cachedNonWindowsKey) {
      cachedNonWindowsKey.asked = true
      if (cachedNonWindowsKey.settled && !cachedNonWindowsKey.failed) {
        rememberCursorKeychainAllowed(true)
      }
    } else if (!asked && !cachedNonWindowsKey && !(await isCursorKeychainAllowed())) {
      return { status: 'needs-permission' }
    }
  }
  const waitForKey = (key: Promise<EncryptionKeyResult | null>) =>
    platform === 'darwin'
      ? waitForSharedKeychainRead(
          key,
          click && Math.max(0, click.deadline - performance.now())
        ).catch(() => {
          // A slow background read means macOS is asking; don't ask again at the next launch.
          if (!cachedNonWindowsKey?.asked) {
            rememberCursorKeychainAllowed(false)
          }
          return null
        })
      : key
  const entry = cachedNonWindowsKey
  let keyResult = await (click
    ? entry && waitForKey(entry.promise)
    : waitForKey(readCachedSafeStorageKey(platform, retryKeyError, asked)))
  let plaintext = keyResult && decryptChromiumEncryptedValue(encrypted, keyResult)
  if (click && !plaintext && (entry?.sequence ?? 0) <= click.sequence) {
    if (entry !== cachedNonWindowsKey) {
      keyResult = cachedNonWindowsKey && (await waitForKey(cachedNonWindowsKey.promise))
    } else if (click.deadline > performance.now() && !click.signal.aborted) {
      keyResult = await waitForKey(startSafeStorageKeyRead(platform, asked))
    }
    plaintext = keyResult && decryptChromiumEncryptedValue(encrypted, keyResult)
  }
  if (!keyResult) {
    return { status: 'error', error: IDE_KEY_ERROR }
  }
  // On explicit refresh, retry key lookup once if Cursor rotated its Safe Storage key.
  if (!plaintext && retryKeyError) {
    cachedNonWindowsKey = null
    keyResult = await readCachedSafeStorageKey(platform, true, asked)
    if (!keyResult) {
      return { status: 'error', error: IDE_KEY_ERROR }
    }
    plaintext = decryptChromiumEncryptedValue(encrypted, keyResult)
  }
  return plaintext
    ? { status: 'ok', token: plaintext.toString('utf-8') }
    : { status: 'undecryptable' }
}

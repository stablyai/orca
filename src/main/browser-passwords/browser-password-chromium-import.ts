import { existsSync } from 'node:fs'
import { join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import {
  decryptChromiumEncryptedValue,
  cookieEncryptionVersion
} from '../browser/cookies/sources/browser-cookie-decryption'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  isSafeBrowserProfileDirectory,
  type ChromiumBrowserDef
} from '../browser/cookies/sources/browser-cookie-source-profiles'
import { getEncryptionKey } from '../browser/cookies/sources/browser-cookie-key'
import type { EncryptionKeyResult } from '../browser/cookies/sources/chromium-encryption-key-contract'
import { createChromiumCookieSnapshot } from '../browser/cookies/chromium/chromium-cookie-snapshot'
import { translateMain } from '../i18n/main-i18n'
import type { BrowserPasswordImportRow } from './browser-password-import-merge'
import { toBrowserPasswordOrigin } from './browser-password-origin'

/** The local and the account (Google-synced) password stores; a profile may have either or both. */
const LOGIN_DATABASE_FILES = ['Login Data', 'Login Data For Account'] as const

// Chrome stores times as microseconds since 1601-01-01 UTC.
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000n

// PasswordForm::Scheme::kHtml; the others are HTTP auth and Android credentials.
const HTML_FORM_SCHEME = 0

export type ChromiumBrowserPasswordsFailureReason =
  | 'unsupported-browser'
  | 'invalid-profile'
  | 'not-found'
  | 'copy-failed'
  | 'read-failed'
  | 'key-unavailable'

export type ChromiumBrowserPasswordsResult =
  | { ok: true; rows: BrowserPasswordImportRow[]; undecryptable: number }
  | { ok: false; reason: ChromiumBrowserPasswordsFailureReason; message: string }

type RawLogin = {
  originUrl: string
  username: string
  encryptedPassword: Buffer
  createdAt: number | undefined
  /** Chrome time (microseconds) of the last password change; 0 when there is no usable time. */
  modifiedAt: bigint
}

type ReadLoginsResult =
  | { ok: true; logins: RawLogin[] }
  | { ok: false; reason: 'copy-failed' | 'read-failed' }

function toEpochMs(chromeTime: unknown): number | undefined {
  if (typeof chromeTime !== 'bigint' || chromeTime <= 0n) {
    return undefined
  }
  const ms = Number(chromeTime / 1000n - CHROME_EPOCH_OFFSET_MS)
  return ms > 0 ? ms : undefined
}

/** Falls back to the creation time, as Chrome's own schema migration and sync do. */
function passwordModifiedAt(dateModified: unknown, dateCreated: unknown, now: number): bigint {
  // A future time is a clock error and must not win every comparison.
  const usable = [dateModified, dateCreated].find(
    (time): time is bigint => typeof time === 'bigint' && (toEpochMs(time) ?? Infinity) <= now
  )
  return usable ?? 0n
}

function readLoginRows(databasePath: string): RawLogin[] {
  // Why readBigInts: Chrome timestamps can exceed Number.MAX_SAFE_INTEGER.
  const database = new SyncDatabase(databasePath, {
    foreignReadOnly: true,
    readBigInts: true,
    timeout: 250
  })
  try {
    const columns = new Set(
      database
        .prepare('PRAGMA table_info(logins)')
        .all()
        .map((column) => column.name)
    )
    const has = (name: string): boolean => columns.has(name)
    if (!has('origin_url') || !has('username_value') || !has('password_value')) {
      throw new Error('logins table is missing required columns')
    }
    const select = [
      'origin_url',
      'username_value',
      'password_value',
      has('blacklisted_by_user') ? 'blacklisted_by_user' : '0 AS blacklisted_by_user',
      has('scheme') ? 'scheme' : `${HTML_FORM_SCHEME} AS scheme`,
      has('date_created') ? 'date_created' : '0 AS date_created',
      // Added in Chrome 94.
      has('date_password_modified') ? 'date_password_modified' : '0 AS date_password_modified'
    ].join(', ')
    const now = Date.now()
    const logins: RawLogin[] = []
    for (const row of database.prepare(`SELECT ${select} FROM logins`).all()) {
      const { origin_url, username_value, password_value, blacklisted_by_user, scheme } = row
      // "Never save" rows carry no password; non-HTML schemes are not web form logins.
      if (Number(blacklisted_by_user) !== 0 || Number(scheme) !== HTML_FORM_SCHEME) {
        continue
      }
      if (typeof origin_url !== 'string' || !(password_value instanceof Uint8Array)) {
        continue
      }
      // An empty blob is a federated (e.g. Google sign-in) credential: there is no password.
      if (password_value.length === 0) {
        continue
      }
      logins.push({
        originUrl: origin_url,
        username: typeof username_value === 'string' ? username_value : '',
        encryptedPassword: Buffer.from(password_value),
        createdAt: toEpochMs(row.date_created),
        modifiedAt: passwordModifiedAt(row.date_password_modified, row.date_created, now)
      })
    }
    return logins
  } finally {
    database.close()
  }
}

function readLoginDatabase(sourcePath: string, fileName: string): ReadLoginsResult {
  let snapshot: ReturnType<typeof createChromiumCookieSnapshot>
  try {
    // Why a snapshot: an open browser may hold recent logins only in the WAL.
    snapshot = createChromiumCookieSnapshot(sourcePath, { fileName })
  } catch {
    return { ok: false, reason: 'copy-failed' }
  }
  try {
    return { ok: true, logins: readLoginRows(snapshot.databasePath) }
  } catch {
    return { ok: false, reason: 'read-failed' }
  } finally {
    snapshot.cleanup()
  }
}

/**
 * Keeps the most recently changed password per origin and username; ties keep the first one read.
 * Never attempts v20 (app-bound) values; those, and any value that fails to decrypt, are counted.
 */
function decryptLogins(
  logins: readonly RawLogin[],
  key: EncryptionKeyResult | null
): { rows: BrowserPasswordImportRow[]; undecryptable: number } {
  const newest = new Map<string, { row: BrowserPasswordImportRow; modifiedAt: bigint }>()
  const undecryptableModifiedAt = new Map<string, bigint>()
  let undecryptable = 0
  for (const login of logins) {
    const version = cookieEncryptionVersion(login.encryptedPassword)
    const decrypted =
      key && (version === 'v10' || version === 'v11' || version === 'v12')
        ? decryptChromiumEncryptedValue(login.encryptedPassword, key)
        : null
    const origin = toBrowserPasswordOrigin(login.originUrl)
    const identity = JSON.stringify([origin, login.username])
    if (!decrypted) {
      undecryptable += 1
      if (login.modifiedAt > (undecryptableModifiedAt.get(identity) ?? 0n)) {
        undecryptableModifiedAt.set(identity, login.modifiedAt)
      }
      continue
    }
    const password = decrypted.toString('utf8')
    // The vault rejects and counts unusable rows, so they never compete with usable ones.
    const candidateKey =
      origin && password ? identity : JSON.stringify([login.originUrl, login.username, password])
    const current = newest.get(candidateKey)
    if (current?.row.password === password) {
      if (login.modifiedAt > current.modifiedAt) {
        current.modifiedAt = login.modifiedAt
      }
      continue
    }
    if (current && current.modifiedAt >= login.modifiedAt) {
      continue
    }
    newest.set(candidateKey, {
      row: {
        origin: login.originUrl,
        username: login.username,
        password,
        ...(login.createdAt === undefined ? {} : { createdAt: login.createdAt })
      },
      modifiedAt: login.modifiedAt
    })
  }
  // Saving a password older than the undecryptable one would make the later CSV import a conflict.
  const rows = [...newest]
    .filter(([id, { modifiedAt }]) => modifiedAt >= (undecryptableModifiedAt.get(id) ?? 0n))
    .map(([, { row }]) => row)
  return { rows, undecryptable }
}

function needsKey(logins: readonly RawLogin[]): boolean {
  return logins.some((login) => {
    const version = cookieEncryptionVersion(login.encryptedPassword)
    return version === 'v10' || version === 'v11' || version === 'v12'
  })
}

/** Reads saved logins from a Chromium-family profile on the machine Orca's UI runs on. */
export async function readChromiumBrowserPasswords(input: {
  browserFamily: ChromiumBrowserDef['family']
  profileDirectory: string
  // The install root an import already chose, so every category reads the same install.
  rootPath?: string
  getKey?: () => Promise<EncryptionKeyResult | null>
}): Promise<ChromiumBrowserPasswordsResult> {
  const def = CHROMIUM_BROWSERS.find((browser) => browser.family === input.browserFamily)
  const root = def ? (input.rootPath ?? (await browserRootPath(def))) : null
  if (!def || !root) {
    return {
      ok: false,
      reason: 'unsupported-browser',
      message: translateMain(
        'browser.passwords.import.unsupportedBrowser',
        'This browser is not supported on this platform.'
      )
    }
  }
  if (!isSafeBrowserProfileDirectory(input.profileDirectory)) {
    return {
      ok: false,
      reason: 'invalid-profile',
      message: translateMain(
        'browser.passwords.import.invalidProfile',
        'Invalid {{browser}} profile.',
        { browser: def.label }
      )
    }
  }
  const sources = LOGIN_DATABASE_FILES.map((fileName) => ({
    fileName,
    path: join(root, input.profileDirectory, fileName)
  })).filter((source) => existsSync(source.path))
  if (sources.length === 0) {
    return {
      ok: false,
      reason: 'not-found',
      message: translateMain(
        'browser.passwords.import.notFound',
        'No saved passwords found in {{browser}}.',
        { browser: def.label }
      )
    }
  }

  const logins: RawLogin[] = []
  for (const source of sources) {
    const read = readLoginDatabase(source.path, source.fileName)
    if (!read.ok) {
      return {
        ok: false,
        reason: read.reason,
        message:
          read.reason === 'copy-failed'
            ? translateMain(
                'browser.passwords.import.copyFailed',
                'Could not copy {{browser}} saved passwords. Try closing {{browser}} first.',
                { browser: def.label }
              )
            : translateMain(
                'browser.passwords.import.readFailed',
                'Could not read {{browser}} saved passwords.',
                { browser: def.label }
              )
      }
    }
    logins.push(...read.logins)
  }

  const keyNeeded = needsKey(logins)
  const key = keyNeeded
    ? await (input.getKey
        ? input.getKey()
        : getEncryptionKey(def.keychainService, def.keychainAccount, { family: def.family }))
    : null
  if (keyNeeded && !key) {
    return {
      ok: false,
      reason: 'key-unavailable',
      message: translateMain(
        'browser.cookieImport.errors.encryptionKeyDenied',
        'Could not access {{browser}} encryption key. The OS may have denied access.',
        { browser: def.label }
      )
    }
  }
  return { ok: true, ...decryptLogins(logins, key) }
}

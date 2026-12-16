import { isGoogleCookieDomain } from '../policy/cookie-import-exclusions'
import { app } from 'electron'
import { access, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { getSecretStore, hasSecretStore } from '../../../../shared/secure-storage/secret-store'
import { writeSecureFile } from '../../../../shared/secure-storage/secure-file'
import { isValidCdpCookie, type CdpCookie } from '../browser-cdp-cookie'
import {
  isSnapshotSlot,
  persistedSlot,
  pruneSnapshotSlot,
  sealedBytes,
  type SnapshotSlot,
  type OpenSnapshotSlot
} from './browser-session-cookie-snapshot-slot'

const SNAPSHOT_FORMAT = 'orca-browser-session-cookies-v1'
const SNAPSHOT_DIRECTORY = 'browser-session-cookies'
const ROUTE_SNAPSHOT_DIRECTORY = 'route-partitions'
const MAX_ALTERNATE_SNAPSHOTS = 3

let profileDirectory: string | null = null

export function configureBrowserSessionCookieSnapshots(directory: string): void {
  profileDirectory = directory
}

function snapshotDirectory(): string {
  return join(profileDirectory ?? app.getPath('userData'), SNAPSHOT_DIRECTORY)
}

export function snapshotPath(profileId: string): string {
  return join(snapshotDirectory(), `${encodeURIComponent(profileId)}.json`)
}

// Why its own folder: a profile id can never name a route partition's file, or the reverse.
export function routeSnapshotPath(partition: string): string {
  if (!isBrowserRoutePartition(partition)) {
    throw new Error('browser_route_partition_identity_invalid')
  }
  return join(
    snapshotDirectory(),
    ROUTE_SNAPSHOT_DIRECTORY,
    `${partition.slice('persist:'.length)}.json`
  )
}

type PersistedSnapshot = {
  format: typeof SNAPSHOT_FORMAT
  /** base64 sealed JSON of the CDP cookies. */
  cookies: SnapshotSlot
  /** Sealed blobs from other OS keychains preserved across saves, newest first. */
  alternates?: SnapshotSlot[]
}

export type SessionCookieSnapshot = {
  cookies: CdpCookie[]
  alternates: SnapshotSlot[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function uniqueNonEmptyBlobs(blobs: readonly SnapshotSlot[]): SnapshotSlot[] {
  const unique = new Map<string, SnapshotSlot>()
  for (const blob of blobs) {
    const sealed = sealedBytes(blob)
    if (sealed && !unique.has(sealed)) {
      unique.set(sealed, blob)
    }
  }
  return [...unique.values()]
}

type UnsealBlobsResult =
  | { status: 'opened'; snapshot: SessionCookieSnapshot; source: OpenSnapshotSlot }
  | { status: 'invalid-rows' }
  | { status: 'none-unsealed' }

function tryUnsealBlobs(blobs: readonly SnapshotSlot[]): UnsealBlobsResult {
  for (let index = 0; index < blobs.length; index++) {
    const blob = blobs[index]
    const sealed = sealedBytes(blob)
    const cookies = unsealSnapshot(Buffer.from(sealed, 'base64'))
    if (cookies === undefined) {
      continue
    }
    if (!Array.isArray(cookies) || !cookies.every(isValidCdpCookie)) {
      return { status: 'invalid-rows' }
    }
    const alternates = blobs
      .filter((_, otherIndex) => otherIndex !== index)
      .slice(0, MAX_ALTERNATE_SNAPSHOTS)
    const rows: (CdpCookie | null)[] =
      typeof blob !== 'string' && blob.excludeGoogle
        ? cookies.map((cookie) => (isGoogleCookieDomain(cookie.domain ?? '') ? null : cookie))
        : cookies
    if (typeof blob !== 'string') {
      for (const excluded of blob.excludedRows) {
        if (excluded >= cookies.length) {
          return { status: 'invalid-rows' }
        }
        rows[excluded] = null
      }
    }
    return {
      status: 'opened',
      source: { sealed, rows },
      snapshot: { cookies: rows.filter((row) => row !== null), alternates }
    }
  }
  return { status: 'none-unsealed' }
}

export type SessionCookieSnapshotUnreadReason =
  | 'keychain_locked'
  | 'unsupported_format'
  | 'io_error'
  | 'invalid_rows'

export type SessionCookieSnapshotReadOutcome =
  | { ok: true; snapshot: SessionCookieSnapshot; source?: OpenSnapshotSlot }
  | { ok: false; reason: SessionCookieSnapshotUnreadReason }

/**
 * A missing file reads as no saved cookies, and so does one that isn't JSON: no key or later Orca
 * can read those bytes, so live cookies may replace them. `{ ok: false, reason }` means a file that
 * might read on a later launch (an I/O error, a newer format, mixed/unusable rows, or a locked
 * keychain): it must be kept and its cause surfaced to the user.
 */
export async function readSessionCookieSnapshotOutcome(
  filePath: string
): Promise<SessionCookieSnapshotReadOutcome> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    return isRecord(error) && error.code === 'ENOENT'
      ? { ok: true, snapshot: { cookies: [], alternates: [] } }
      : { ok: false, reason: 'io_error' }
  }
  let persisted: unknown
  try {
    persisted = JSON.parse(raw)
  } catch {
    return { ok: true, snapshot: { cookies: [], alternates: [] } }
  }
  if (
    !isRecord(persisted) ||
    persisted.format !== SNAPSHOT_FORMAT ||
    !isSnapshotSlot(persisted.cookies) ||
    (persisted.alternates !== undefined &&
      (!Array.isArray(persisted.alternates) || !persisted.alternates.every(isSnapshotSlot)))
  ) {
    return { ok: false, reason: 'unsupported_format' }
  }
  const rawAlternates = persisted.alternates
    ? persisted.alternates.slice(0, MAX_ALTERNATE_SNAPSHOTS)
    : []
  const blobs = uniqueNonEmptyBlobs([persisted.cookies, ...rawAlternates])
  const first = tryUnsealBlobs(blobs)
  if (first.status === 'opened') {
    return { ok: true, snapshot: first.snapshot, source: first.source }
  }
  if (first.status === 'invalid-rows') {
    return { ok: false, reason: 'invalid_rows' }
  }
  // Read again once the store proves it works, so a passing refusal cannot sideline a readable file.
  if (!keychainSealsAndOpens()) {
    return { ok: false, reason: 'keychain_locked' }
  }
  const retry = tryUnsealBlobs(blobs)
  if (retry.status === 'opened') {
    return { ok: true, snapshot: retry.snapshot, source: retry.source }
  }
  if (retry.status === 'invalid-rows') {
    return { ok: false, reason: 'invalid_rows' }
  }
  console.warn(
    '[browser-session-cookies] Saved cookies could not be unsealed with the current keychain; starting a separate slot'
  )
  return {
    ok: true,
    snapshot: { cookies: [], alternates: blobs }
  }
}

export async function readSessionCookieSnapshotState(
  filePath: string
): Promise<SessionCookieSnapshot | null> {
  const outcome = await readSessionCookieSnapshotOutcome(filePath)
  return outcome.ok ? outcome.snapshot : null
}

export async function readSessionCookieSnapshot(filePath: string): Promise<CdpCookie[] | null> {
  return (await readSessionCookieSnapshotState(filePath))?.cookies ?? null
}

function unsealSnapshot(sealed: Buffer): unknown {
  try {
    return JSON.parse(getSecretStore().decryptString(sealed))
  } catch {
    return undefined
  }
}

/**
 * A weaker or unavailable store (a locked or unselected Linux keyring) may only lack the key for
 * now, and a mock keychain (dev and test runs) has its own key, so neither proves a key is gone.
 */
function keychainSealsAndOpens(): boolean {
  try {
    const store = getSecretStore()
    if (store.describeSealing?.().kind !== 'os-keychain' || store.mockKeychain?.() === true) {
      return false
    }
    const probe = 'orca-browser-session-cookies-probe'
    return store.decryptString(store.encryptString(probe)) === probe
  } catch {
    return false
  }
}

export function canSealSessionCookies(): boolean {
  return hasSecretStore() && getSecretStore().isEncryptionAvailable()
}

function sealCookies(cookies: readonly CdpCookie[]): string | null {
  try {
    if (canSealSessionCookies()) {
      return getSecretStore().encryptString(JSON.stringify(cookies)).toString('base64')
    }
  } catch {
    // Keychain access can fail between the availability check and encryption.
  }
  return null
}

/** An empty set removes the file unless alternate keychain blobs remain. */
export async function writeSessionCookieSnapshot(
  filePath: string,
  cookies: readonly CdpCookie[],
  alternates: readonly SnapshotSlot[] = [],
  previous?: OpenSnapshotSlot | null
): Promise<{ source: OpenSnapshotSlot | null; complete: boolean }> {
  if (!cookies.every(isValidCdpCookie)) {
    throw new Error('browser_session_cookies_invalid')
  }
  let source: OpenSnapshotSlot | null = null
  let complete = true
  if (cookies.length) {
    const sealed = sealCookies(cookies)
    if (sealed) {
      source = { sealed, rows: cookies }
    } else {
      if (previous === undefined) {
        throw new Error('browser_session_cookies_unsealable')
      }
      source = previous && pruneSnapshotSlot(previous, cookies)
      const retained = source?.rows.filter(Boolean).length ?? 0
      complete = retained === cookies.length
    }
  }
  const slots = uniqueNonEmptyBlobs(alternates).slice(
    0,
    source ? MAX_ALTERNATE_SNAPSHOTS : MAX_ALTERNATE_SNAPSHOTS + 1
  )
  if (source) {
    slots.unshift(persistedSlot(source))
  }
  if (!slots.length) {
    await removeSessionCookieSnapshot(filePath)
  } else {
    const [primary, ...rest] = slots
    const persisted: PersistedSnapshot = {
      format: SNAPSHOT_FORMAT,
      cookies: primary,
      ...(rest.length > 0 ? { alternates: rest } : {})
    }
    writeSecureFile(filePath, JSON.stringify(persisted), { durable: 'compatible' })
  }
  return { source, complete }
}

export async function removeSessionCookieSnapshot(filePath: string): Promise<void> {
  await rm(filePath, { force: true })
}

/** True only when the snapshot file is confirmed absent (ENOENT). */
export async function isSessionCookieSnapshotAbsent(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return false
  } catch (error) {
    return isRecord(error) && error.code === 'ENOENT'
  }
}

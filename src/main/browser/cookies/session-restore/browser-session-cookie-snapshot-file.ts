import { app } from 'electron'
import { access, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { BROWSER_SIDECAR_COOKIE_WARNING } from '#shared/browser/runtime/browser-sidecar-lifetime'
import { readLinuxBackend } from '../../../host/electron-secret-store'
import { getBrowserEngineSidecarAppName } from '../../../runtime/rpc/callers/browser-engine-sidecar-launch'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { getSecretStore, hasSecretStore } from '../../../../shared/secure-storage/secret-store'
import { writeSecureFile } from '../../../../shared/secure-storage/secure-file'
import { isValidCdpCookie, type CdpCookie } from '../browser-cdp-cookie'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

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
  cookies: string
  /** Sealed blobs from other OS keychains preserved across saves, newest first. */
  alternates?: string[]
}

export type SessionCookieSnapshot = {
  cookies: CdpCookie[]
  alternates: string[]
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function uniqueNonEmptyBlobs(blobs: readonly string[]): string[] {
  const unique: string[] = []
  for (const blob of blobs) {
    if (blob.length > 0 && !unique.includes(blob)) {
      unique.push(blob)
    }
  }
  return unique
}

type UnsealBlobsResult =
  | { status: 'opened'; snapshot: SessionCookieSnapshot }
  | { status: 'invalid-rows' }
  | { status: 'none-unsealed' }

function tryUnsealBlobs(blobs: readonly string[]): UnsealBlobsResult {
  for (let index = 0; index < blobs.length; index++) {
    const cookies = unsealSnapshot(Buffer.from(blobs[index], 'base64'))
    if (cookies === undefined) {
      continue
    }
    if (!Array.isArray(cookies) || !cookies.every(isValidCdpCookie)) {
      return { status: 'invalid-rows' }
    }
    const alternates = blobs
      .filter((_, otherIndex) => otherIndex !== index)
      .slice(0, MAX_ALTERNATE_SNAPSHOTS)
    return { status: 'opened', snapshot: { cookies, alternates } }
  }
  return { status: 'none-unsealed' }
}

export type SessionCookieSnapshotUnreadReason =
  | 'keychain_locked'
  | 'keychain_unavailable'
  | 'unsupported_format'
  | 'io_error'
  | 'invalid_rows'

type CookieKeyringIssue = 'keychain_locked' | 'keychain_unavailable'
let sidecarKeyring: Promise<CookieKeyringIssue | null> | undefined
let sidecarFailureAt: number | undefined
let warnedAboutKeyring = false

// Share failures within a save window or overlapping reads. New reads and durable saves retry immediately.
function sidecarCookieKeyringFailure(
  retryFailure: boolean
): Promise<CookieKeyringIssue | null> | undefined {
  const application = getBrowserEngineSidecarAppName()
  if (application === undefined || readLinuxBackend() !== 'gnome_libsecret') {
    return
  }
  if (retryFailure && sidecarFailureAt !== undefined) {
    sidecarKeyring = undefined
    sidecarFailureAt = undefined
  }
  return (sidecarKeyring ??= (async () => {
    const state = await import('../../../linux-secret-service/secret-service-unlock')
      .then(({ probeApplicationWithoutPrompt }) => probeApplicationWithoutPrompt(application))
      .catch(() => 'unavailable')
    if (state === 'unlocked') {
      // Electron reuses its first successful Linux lookup for the life of the process.
      return null
    }
    sidecarFailureAt = performance.now()
    if (!warnedAboutKeyring) {
      warnedAboutKeyring = true
      try {
        console.warn(BROWSER_SIDECAR_COOKIE_WARNING)
        process.send?.(BROWSER_SIDECAR_COOKIE_WARNING, () => {})
      } catch {
        // A failed warning must still leave the unread snapshot protected.
      }
    }
    return state === 'locked' ? 'keychain_locked' : 'keychain_unavailable'
  })())
}

type SessionCookieSnapshotReadOutcome =
  | { ok: true; snapshot: SessionCookieSnapshot }
  | { ok: false; reason: SessionCookieSnapshotUnreadReason }

/**
 * A missing file reads as no saved cookies, and so does one that isn't JSON: no key or later Orca
 * can read those bytes, so live cookies may replace them. `{ ok: false, reason }` means a file that
 * might read on a later launch (an I/O error, a newer format, mixed/unusable rows, or a locked
 * keychain): keep it intact for a later retry.
 */
export async function readSessionCookieSnapshotOutcome(
  filePath: string
): Promise<SessionCookieSnapshotReadOutcome> {
  const failedProbe = sidecarFailureAt === undefined ? undefined : sidecarKeyring
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    return isPlainRecord(error) && error.code === 'ENOENT'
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
    !isPlainRecord(persisted) ||
    persisted.format !== SNAPSHOT_FORMAT ||
    typeof persisted.cookies !== 'string' ||
    (persisted.alternates !== undefined && !isStringArray(persisted.alternates))
  ) {
    return { ok: false, reason: 'unsupported_format' }
  }
  const blocked = await sidecarCookieKeyringFailure(sidecarKeyring === failedProbe)
  if (blocked) {
    return { ok: false, reason: blocked }
  }
  const rawAlternates = persisted.alternates
    ? persisted.alternates.slice(0, MAX_ALTERNATE_SNAPSHOTS)
    : []
  const blobs = uniqueNonEmptyBlobs([persisted.cookies, ...rawAlternates])
  const first = tryUnsealBlobs(blobs)
  if (first.status === 'opened') {
    return { ok: true, snapshot: first.snapshot }
  }
  if (first.status === 'invalid-rows') {
    return { ok: false, reason: 'invalid_rows' }
  }
  // Read again once the store proves it works, so a passing refusal cannot sideline a readable file.
  const reason = keychainProbeFailure()
  if (reason) {
    return { ok: false, reason }
  }
  const retry = tryUnsealBlobs(blobs)
  if (retry.status === 'opened') {
    return { ok: true, snapshot: retry.snapshot }
  }
  if (retry.status === 'invalid-rows') {
    return { ok: false, reason: 'invalid_rows' }
  }
  console.warn(
    '[browser-session-cookies] Saved cookies could not be unsealed with the current keychain; starting a separate slot'
  )
  return {
    ok: true,
    snapshot: { cookies: [], alternates: blobs.slice(0, MAX_ALTERNATE_SNAPSHOTS) }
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

// Only a working, non-mock OS keychain can prove we need a separate slot.
function keychainProbeFailure(): 'keychain_unavailable' | 'keychain_locked' | null {
  if (!hasSecretStore()) {
    return 'keychain_unavailable'
  }
  try {
    const store = getSecretStore()
    if (store.describeSealing?.().kind !== 'os-keychain' || store.mockKeychain?.() === true) {
      return 'keychain_unavailable'
    }
    const probe = 'orca-browser-session-cookies-probe'
    return store.decryptString(store.encryptString(probe)) === probe ? null : 'keychain_locked'
  } catch {
    return 'keychain_locked'
  }
}

export async function canSealSessionCookies(retryDelayMs = 0): Promise<boolean> {
  const retry =
    sidecarFailureAt !== undefined && performance.now() - sidecarFailureAt >= retryDelayMs
  return (
    hasSecretStore() &&
    !(await sidecarCookieKeyringFailure(retry)) &&
    getSecretStore().isEncryptionAvailable()
  )
}

/** An empty set removes the file unless alternate keychain blobs remain; unusable rows fail before touching disk. */
export async function writeSessionCookieSnapshot(
  filePath: string,
  cookies: readonly CdpCookie[],
  alternates: readonly string[] = []
): Promise<void> {
  const keptAlternates = uniqueNonEmptyBlobs(alternates).slice(0, MAX_ALTERNATE_SNAPSHOTS)
  let persisted: PersistedSnapshot
  if (cookies.length === 0) {
    if (keptAlternates.length === 0) {
      await removeSessionCookieSnapshot(filePath)
      return
    }
    const [primary, ...rest] = keptAlternates
    persisted = {
      format: SNAPSHOT_FORMAT,
      cookies: primary,
      ...(rest.length > 0 ? { alternates: rest } : {})
    }
  } else {
    if (!cookies.every(isValidCdpCookie)) {
      throw new Error('browser_session_cookies_invalid')
    }
    // Session cookies never sit on disk in the clear. Why fail rather than remove the file: it may
    // hold other sites' sign-ins, which an unrelated write must not drop.
    if (!(await canSealSessionCookies())) {
      throw new Error('browser_session_cookies_unsealable')
    }
    persisted = {
      format: SNAPSHOT_FORMAT,
      cookies: getSecretStore().encryptString(JSON.stringify(cookies)).toString('base64'),
      ...(keptAlternates.length > 0 ? { alternates: keptAlternates } : {})
    }
  }
  writeSecureFile(filePath, JSON.stringify(persisted))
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
    return isPlainRecord(error) && error.code === 'ENOENT'
  }
}

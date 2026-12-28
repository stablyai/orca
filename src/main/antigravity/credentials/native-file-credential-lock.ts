import { randomBytes } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm, rmdir, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { isSafeOwnedDirectory } from '../../../shared/secure-storage/owned-private-directory'
import { PRIVATE_STAGE_ERROR, type CredentialStagePaths } from './native-file-credential-stage'

export const CREDENTIAL_LOCK_STALE_MS = 4_000
const LEGACY_EMPTY_LOCK_STALE_MS = 10_000
const LOCK_HEARTBEAT_MS = 1_000
const LOCK_COMPROMISE_MARGIN_MS = 1_500
const MAX_LOCK_ATTEMPTS = 28
export const LEASE_NONCE_HEX_LENGTH = 24
const LEASE_ENTRY_PATTERN = /^[0-9a-f]{24}\.lease$/
const POSIX_CREATE_PRIVATE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)

const pause = (ms: number): Promise<void> => new Promise((resolveFn) => setTimeout(resolveFn, ms))

function createLockedError(lockPath: string): NodeJS.ErrnoException {
  return Object.assign(new Error('Antigravity credential switch lock is currently held.'), {
    code: 'ELOCKED',
    file: lockPath
  })
}

async function renameIntoLockSlot(stagingDir: string, lockPath: string): Promise<boolean> {
  try {
    await rename(stagingDir, lockPath)
    return true
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'ENOTDIR') {
      return false
    }
    throw error
  }
}

export async function rmdirIfEmpty(dirPath: string): Promise<void> {
  try {
    await rmdir(dirPath)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') {
      throw error
    }
  }
}

function isOwnedPrivateOrDefaultDir(meta: Stats): boolean {
  return (
    meta.isDirectory() &&
    (!process.getuid || meta.uid === process.getuid()) &&
    (meta.mode & 0o022) === 0
  )
}

async function inspectReapableLockStagingDir(
  stagingPath: string,
  nonce: string
): Promise<'none' | 'empty' | 'lease'> {
  const stagingMeta = await lstat(stagingPath).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (
    !stagingMeta ||
    !isSafeOwnedDirectory(stagingMeta) ||
    Date.now() - stagingMeta.mtimeMs < CREDENTIAL_LOCK_STALE_MS
  ) {
    return 'none'
  }
  const entries = await readdir(stagingPath).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!entries) {
    return 'none'
  }
  const expectedLease = `${nonce}.lease`
  if (entries.length === 0) {
    return 'empty'
  }
  if (entries.length !== 1 || entries[0] !== expectedLease) {
    return 'none'
  }
  const leaseMeta = await lstat(join(stagingPath, expectedLease)).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!leaseMeta || !leaseMeta.isFile() || leaseMeta.size !== 0 || (leaseMeta.mode & 0o077) !== 0) {
    return 'none'
  }
  return 'lease'
}

export async function hasReapableLockStagingEntry(
  stageDir: string,
  base: string,
  entries: readonly string[],
  extractNonce: (baseName: string, entry: string) => string | null
): Promise<boolean> {
  for (const entry of entries) {
    const nonce = extractNonce(base, entry)
    if (nonce && (await inspectReapableLockStagingDir(join(stageDir, entry), nonce)) !== 'none') {
      return true
    }
  }
  return false
}

/** Removes an abandoned staging directory only if it contains at most its own empty 24-hex lease file. */
export async function reapAbandonedLockStagingDir(
  stagingPath: string,
  nonce: string
): Promise<void> {
  const state = await inspectReapableLockStagingDir(stagingPath, nonce)
  if (state === 'none') {
    return
  }
  if (state === 'lease') {
    await rm(join(stagingPath, `${nonce}.lease`), { force: true })
  }
  await rmdirIfEmpty(stagingPath)
}

/**
 * Checks whether `paths.lockPath` is absent or reclaimably stale without creating staging dirs.
 * Reclaims only a single verified empty 24-hex stale lease file (or stale empty legacy dir),
 * never calling recursive removal so a concurrent acquirer's fresh lease cannot be deleted.
 */
async function ensureLockSlotAvailable(paths: CredentialStagePaths): Promise<boolean> {
  let lockMeta
  try {
    lockMeta = await lstat(paths.lockPath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
  if (!isOwnedPrivateOrDefaultDir(lockMeta)) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
  const now = Date.now()
  if (now - lockMeta.mtimeMs < CREDENTIAL_LOCK_STALE_MS) {
    return false
  }
  let entries: string[]
  try {
    entries = await readdir(paths.lockPath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
  if (entries.length === 0) {
    if (now - lockMeta.mtimeMs < LEGACY_EMPTY_LOCK_STALE_MS) {
      return false
    }
    await rmdirIfEmpty(paths.lockPath)
    return true
  }
  if (entries.length !== 1 || !LEASE_ENTRY_PATTERN.test(entries[0]!)) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
  const leaseName = entries[0]!
  let leaseMeta
  try {
    leaseMeta = await lstat(join(paths.lockPath, leaseName))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      await rmdirIfEmpty(paths.lockPath)
      return true
    }
    throw error
  }
  if (!leaseMeta.isFile() || leaseMeta.size !== 0 || (leaseMeta.mode & 0o077) !== 0) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
  if (now - leaseMeta.mtimeMs < CREDENTIAL_LOCK_STALE_MS) {
    return false
  }
  await rm(join(paths.lockPath, leaseName), { force: true })
  await rmdirIfEmpty(paths.lockPath)
  return true
}

async function prepareAndAcquireLock(
  paths: CredentialStagePaths,
  maxAttempts: number
): Promise<{ leasePath: string; leaseDeadlineMs: number }> {
  const nonce = randomBytes(LEASE_NONCE_HEX_LENGTH / 2).toString('hex')
  const leaseName = `${nonce}.lease`
  const stagingDir = join(paths.stageDir, `${paths.base}.lock-staging.${nonce}`)
  const stagedLeasePath = join(stagingDir, leaseName)
  let stagingCreated = false
  let acquired = false
  let stagedAt = 0
  try {
    for (let attempt = 0; ; attempt++) {
      if (await ensureLockSlotAvailable(paths)) {
        stagedAt = Date.now()
        await mkdir(stagingDir, { mode: 0o700 })
        stagingCreated = true
        const handle = await open(stagedLeasePath, POSIX_CREATE_PRIVATE_FLAGS, 0o600)
        await handle.close()
        if (await renameIntoLockSlot(stagingDir, paths.lockPath)) {
          acquired = true
          break
        }
        await rm(stagedLeasePath, { force: true }).catch(() => {})
        await rmdirIfEmpty(stagingDir).catch(() => {})
        stagingCreated = false
      }
      if (attempt >= maxAttempts) {
        throw createLockedError(paths.lockPath)
      }
      await pause(Math.min(200, 15 * (attempt + 1)))
    }
  } finally {
    if (stagingCreated && !acquired) {
      await rm(stagedLeasePath, { force: true }).catch(() => {})
      await rmdirIfEmpty(stagingDir).catch(() => {})
    }
  }
  const leasePath = join(paths.lockPath, leaseName)
  const leaseDeadlineMs = stagedAt + CREDENTIAL_LOCK_STALE_MS - LOCK_COMPROMISE_MARGIN_MS
  if (Date.now() >= leaseDeadlineMs) {
    await rm(leasePath, { force: true }).catch(() => {})
    await rmdirIfEmpty(paths.lockPath).catch(() => {})
    throw createLockedError(paths.lockPath)
  }
  return { leasePath, leaseDeadlineMs }
}

export async function withCredentialSwitchLock<T>(
  paths: CredentialStagePaths,
  run: (isCompromised: () => boolean) => Promise<T>,
  options: { maxAttempts?: number } = {}
): Promise<T> {
  const { leasePath, leaseDeadlineMs: initialDeadline } = await prepareAndAcquireLock(
    paths,
    options.maxAttempts ?? MAX_LOCK_ATTEMPTS
  )
  let leaseDeadlineMs = initialDeadline
  let compromised = false
  let released = false
  const isCompromised = (): boolean => {
    if (!compromised && Date.now() >= leaseDeadlineMs) {
      compromised = true
    }
    return compromised
  }
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleHeartbeat = (): void => {
    if (released || compromised) {
      return
    }
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null
      const beatStart = Date.now()
      if (released || compromised || beatStart >= leaseDeadlineMs) {
        compromised = !released
        return
      }
      const seconds = beatStart / 1000
      void Promise.all([
        utimes(leasePath, seconds, seconds),
        utimes(paths.lockPath, seconds, seconds)
      ]).then(
        () => {
          if (released || compromised || Date.now() >= leaseDeadlineMs) {
            compromised = !released
            return
          }
          leaseDeadlineMs = beatStart + CREDENTIAL_LOCK_STALE_MS - LOCK_COMPROMISE_MARGIN_MS
          scheduleHeartbeat()
        },
        () => {
          compromised = true
        }
      )
    }, LOCK_HEARTBEAT_MS)
    heartbeatTimer.unref?.()
  }
  scheduleHeartbeat()
  try {
    return await run(isCompromised)
  } finally {
    released = true
    if (heartbeatTimer) {
      clearTimeout(heartbeatTimer)
      heartbeatTimer = null
    }
    await rm(leasePath, { force: true }).catch(() => {})
    await rmdirIfEmpty(paths.lockPath).catch(() => {})
  }
}

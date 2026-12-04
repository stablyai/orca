import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { lock } from 'proper-lockfile'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { isSafeOwnedDirectory } from '../../shared/secure-storage/owned-private-directory'
import type { AntigravityNativeCredential } from './native-credential-codec'

export const ANTIGRAVITY_CREDENTIAL_CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'
export const MAX_ANTIGRAVITY_CREDENTIAL_BYTES = 64 * 1024
export const PRIVATE_STAGE_ERROR =
  'Antigravity could not prepare a private credential staging directory.'
export const RECOVERY_CONFLICT =
  'An interrupted Antigravity account switch left a recovery credential while the live token file is unreadable.'

const STAGE_DIR_NAME = '.orca-credential-switch'
const ARCHIVE_DIR_NAME = 'archive'
const MAX_LOCK_ATTEMPTS = 16
const pause = (ms: number): Promise<void> => new Promise((resolveFn) => setTimeout(resolveFn, ms))

export type CredentialStagePaths = {
  dir: string
  base: string
  stageDir: string
  archiveDir: string
  lockPath: string
}

export type AttemptStageFiles = {
  temp: string
  probe: string
  held: string
  rollback: string
}

export function antigravityCredentialStageDir(path: string): string {
  return join(dirname(path), STAGE_DIR_NAME)
}

export function credentialStagePaths(path: string): CredentialStagePaths {
  const dir = dirname(path)
  const base = basename(path)
  const stageDir = join(dir, STAGE_DIR_NAME)
  return {
    dir,
    base,
    stageDir,
    archiveDir: join(stageDir, ARCHIVE_DIR_NAME),
    lockPath: join(stageDir, `${base}.switch.lock`)
  }
}

export function newAttemptStageFiles(paths: CredentialStagePaths): AttemptStageFiles {
  const prefix = join(paths.stageDir, `${paths.base}.${randomBytes(8).toString('hex')}`)
  return {
    temp: `${prefix}.tmp`,
    probe: `${prefix}.probe`,
    held: `${prefix}.held`,
    rollback: `${prefix}.rollback`
  }
}

export function decodeUtf8CredentialBytes(raw: Buffer): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
}

export function markPublishedError(error: unknown): Error {
  const wrapped = error instanceof Error ? error : new Error(String(error))
  return Object.assign(wrapped, { published: true })
}

/** Reads at most 64 KiB into a single bounded backing buffer regardless of short-read chunking. */
export async function readPrivateHandleBounded(
  handle: FileHandle,
  expectedSize: number
): Promise<Buffer> {
  const cap = MAX_ANTIGRAVITY_CREDENTIAL_BYTES
  let buffer = Buffer.allocUnsafe(Math.min(Math.max(expectedSize, 0), cap) + 1)
  let total = 0
  for (;;) {
    if (total === buffer.length) {
      if (total > cap) {
        throw new Error('unsafe credential file')
      }
      const grown = Buffer.allocUnsafe(cap + 1)
      buffer.copy(grown, 0, 0, total)
      buffer = grown
    }
    const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total)
    if (bytesRead === 0) {
      return buffer.subarray(0, total)
    }
    total += bytesRead
    if (total > cap) {
      throw new Error('unsafe credential file')
    }
  }
}

export async function lstatOrNull(filePath: string) {
  try {
    return await lstat(filePath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function lstatBigIntOrNull(filePath: string) {
  try {
    return await lstat(filePath, { bigint: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export function isAttemptTempEntry(base: string, entry: string): boolean {
  const prefix = `${base}.`
  return entry.startsWith(prefix) && /^[0-9a-f]+\.(tmp|probe)$/.test(entry.slice(prefix.length))
}

export function isHeldStageEntry(base: string, entry: string): boolean {
  const prefix = `${base}.`
  return (
    entry === `${base}.held` ||
    (entry.startsWith(prefix) && /^[0-9a-f]+\.held$/.test(entry.slice(prefix.length)))
  )
}

export function isRollbackStageEntry(base: string, entry: string): boolean {
  const prefix = `${base}.`
  return (
    entry === `${base}.rollback` ||
    (entry.startsWith(prefix) && /^[0-9a-f]+\.rollback$/.test(entry.slice(prefix.length)))
  )
}

export function isActiveStageEntry(base: string, entry: string, pathWasPresent: boolean): boolean {
  if (
    isHeldStageEntry(base, entry) ||
    isRollbackStageEntry(base, entry) ||
    isAttemptTempEntry(base, entry)
  ) {
    return true
  }
  return !pathWasPresent && entry === `${base}.switch.lock`
}

async function verifyParentDirSafe(parent: string): Promise<void> {
  const parentMeta = await lstat(parent)
  if (
    !parentMeta.isDirectory() ||
    (process.getuid && parentMeta.uid !== process.getuid()) ||
    (parentMeta.mode & 0o022) !== 0
  ) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
}

export async function verifyPrivateStageDir(stageDir: string): Promise<void> {
  if (!isSafeOwnedDirectory(await lstat(stageDir))) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
  await verifyParentDirSafe(dirname(stageDir))
}

export async function ensurePrivateStageDir(stageDir: string): Promise<void> {
  const parent = dirname(stageDir)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const parentMeta = await lstat(parent)
  // Tighten owned exact-0775 parents (Linux/WSL umask 0002) without clearing special bits or adopting world-writable dirs.
  if (
    parentMeta.isDirectory() &&
    (!process.getuid || parentMeta.uid === process.getuid()) &&
    (parentMeta.mode & 0o7777) === 0o775
  ) {
    await chmod(parent, 0o755)
  }
  await verifyParentDirSafe(parent)
  try {
    await mkdir(stageDir, { mode: 0o700 })
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EEXIST') {
      throw error
    }
  }
  if (!isSafeOwnedDirectory(await lstat(stageDir))) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
}

export async function withCredentialSwitchLock<T>(
  paths: CredentialStagePaths,
  run: (isCompromised: () => boolean) => Promise<T>,
  options: { maxAttempts?: number } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? MAX_LOCK_ATTEMPTS
  let compromised: Error | undefined
  let release: (() => Promise<void>) | undefined
  for (let attempt = 0; ; attempt++) {
    try {
      release = await lock(paths.stageDir, {
        lockfilePath: paths.lockPath,
        realpath: false,
        stale: 10_000,
        retries: 0,
        onCompromised: (error) => {
          compromised = error
        }
      })
      break
    } catch (error) {
      if (errnoCodeOrUnknown(error) !== 'ELOCKED' || attempt >= maxAttempts) {
        throw error
      }
      await pause(Math.min(200, 15 * (attempt + 1)))
    }
  }
  try {
    return await run(() => Boolean(compromised))
  } finally {
    if (!compromised) {
      await release().catch(() => {})
    }
  }
}

export async function readValidLiveCredential(
  path: string,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential
): Promise<AntigravityNativeCredential | null> {
  try {
    const raw = await readRaw(path)
    return raw === null ? null : parseCredential(raw)
  } catch {
    return null
  }
}

export async function readLiveCredentialStrict(
  path: string,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential
): Promise<AntigravityNativeCredential | null> {
  try {
    const raw = await readRaw(path)
    return raw === null ? null : parseCredential(raw)
  } catch {
    throw new Error('The Antigravity execution-host credential file could not be read safely.')
  }
}

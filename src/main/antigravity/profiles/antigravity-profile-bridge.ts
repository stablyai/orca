import { constants, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  FileTooLargeError,
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import * as slots from '../native-credential-slot'
import * as paths from './antigravity-profile-paths'

const APP = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
export const BRIDGE_MANIFEST_FILE = '.orca-bridge-manifest.json'
const EXCLUDED = new Set([
  ...slots.ANTIGRAVITY_LOGIN_FILES,
  slots.ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE,
  'cache',
  '.cli-server.json',
  'lock',
  BRIDGE_MANIFEST_FILE
])
const EXCLUDED_SUFFIX =
  /(?:\.lock(?:\.[^./\\]+)?|\.lck|\.sqlite3?(?:-wal|-shm)?|\.db(?:-wal|-shm)?)$/i

/** Hard exclusion guard: credentials, cache, server state, locks, and SQLite stay isolated. */
export const isExcludedAntigravityProfileName = (name: string): boolean =>
  EXCLUDED.has(name.toLowerCase()) ||
  EXCLUDED_SUFFIX.test(name) ||
  slots.isAgyLoginTempFileName(name)

export const joinRel = (base: string, relPath: string): string => join(base, ...relPath.split('/'))
export const mkdirPrivate = (dir: string) => fs.mkdir(dir, { recursive: true, mode: 0o700 })

export type ValidatedExternalSource =
  | { status: 'absent' }
  | { status: 'rejected'; reason: string }
  | { status: 'error'; error: unknown }
  | { status: 'ok'; kind: 'file' | 'dir'; realPath: string; info: Stats }

export type BoundedReadOutcome =
  | { status: 'absent' | 'oversize' }
  | { status: 'rejected'; reason: string }
  | { status: 'error'; error: unknown }
  | { status: 'ok'; realPath: string; bytes: Buffer }

/** Rejects external aliases escaping `~/.gemini` or resolving into excluded/credential stores. */
export async function validateExternalSource(
  realGemini: string | null,
  sourcePath: string,
  expectedKind: 'file' | 'dir' | 'any'
): Promise<ValidatedExternalSource> {
  if (!realGemini) {
    return { status: 'absent' }
  }
  try {
    if (!(await lstatIfPresent(sourcePath))) {
      return { status: 'absent' }
    }
    const realSource = await fs
      .realpath(sourcePath)
      .catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))
    if (!realSource) {
      return { status: 'absent' }
    }
    const rel = relative(realGemini, realSource)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      return { status: 'rejected', reason: `External source escapes ~/.gemini: ${sourcePath}` }
    }
    if (rel.split(sep).some((seg) => isExcludedAntigravityProfileName(seg))) {
      return {
        status: 'rejected',
        reason: `External source resolves into excluded path: ${sourcePath}`
      }
    }
    const info = await fs
      .stat(realSource)
      .catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))
    const kind = info?.isDirectory() ? 'dir' : info?.isFile() ? 'file' : null
    if (!info || !kind || (expectedKind !== 'any' && kind !== expectedKind)) {
      return { status: 'absent' }
    }
    if (kind === 'dir' && realSource === join(realGemini, APP)) {
      return {
        status: 'rejected',
        reason: `External directory targets app data root: ${sourcePath}`
      }
    }
    return { status: 'ok', kind, realPath: realSource, info }
  } catch (error) {
    return { status: 'error', error }
  }
}

export async function readRegularNoFollowBounded(filePath: string, limit: number): Promise<Buffer> {
  const handle = await fs.open(filePath, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      throw new Error(`Not a regular file: ${filePath}`)
    }
    if (info.size > limit) {
      throw new FileTooLargeError(`File exceeds ${limit} byte limit`)
    }
    return await readLocalFileBounded(handle, limit, info.size)
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Validates and reads a bounded external file without following symlink swaps after validation. */
export async function readValidatedExternalFile(
  realGemini: string | null,
  sourcePath: string
): Promise<BoundedReadOutcome> {
  const checked = await validateExternalSource(realGemini, sourcePath, 'file')
  if (checked.status !== 'ok') {
    return checked
  }
  try {
    return {
      status: 'ok',
      realPath: checked.realPath,
      bytes: await readRegularNoFollowBounded(checked.realPath, ANTIGRAVITY_SETTINGS_MAX_BYTES)
    }
  } catch (error) {
    return error instanceof FileTooLargeError
      ? { status: 'oversize' }
      : isDefinitiveAbsence(error)
        ? { status: 'absent' }
        : { status: 'error', error }
  }
}

/** Syncs a validated POSIX file symlink; removes only matching stale symlinks. */
export async function syncValidatedPosixFileLink(
  profileDir: string,
  target: string,
  source: string,
  validated: ValidatedExternalSource
): Promise<void> {
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(target))
  const existing = await lstatIfPresent(target)
  const sameLink =
    existing?.isSymbolicLink() &&
    resolve(dirname(target), await fs.readlink(target)) === resolve(source)
  if (validated.status !== 'ok') {
    if (sameLink && (validated.status === 'absent' || validated.status === 'rejected')) {
      await fs.unlink(target)
    }
    return
  }
  if (sameLink || (existing && !existing.isSymbolicLink() && !existing.isFile())) {
    return
  }
  if (existing) {
    await fs.unlink(target)
  }
  await mkdirPrivate(dirname(target))
  await fs.symlink(source, target, 'file')
}

/** Strictly link-only history bridge: never writes externally and preserves nonempty private history. */
export async function linkExistingHistoryDir(input: {
  profileDir: string
  realProfile: string
  sourceLink: string
  externalDest: string
  validatedDest: ValidatedExternalSource
  platform: NodeJS.Platform
}): Promise<void> {
  const { profileDir, realProfile, sourceLink, externalDest, validatedDest, platform } = input
  if (validatedDest.status !== 'ok' || paths.isContainedPath(realProfile, validatedDest.realPath)) {
    return
  }
  await paths.assertContainedNonSymlinkPath(profileDir, dirname(sourceLink))
  const existing = await lstatIfPresent(sourceLink)
  if (existing?.isSymbolicLink()) {
    const linked = resolve(dirname(sourceLink), await fs.readlink(sourceLink))
    if (
      linked === resolve(externalDest) ||
      linked === validatedDest.realPath ||
      (await fs.stat(sourceLink).catch(() => null))
    ) {
      return
    }
    await fs.unlink(sourceLink)
  } else if (existing) {
    if (!existing.isDirectory() || (await fs.readdir(sourceLink)).length > 0) {
      return
    }
    await fs.rmdir(sourceLink)
  }
  await mkdirPrivate(dirname(sourceLink))
  await fs.symlink(externalDest, sourceLink, platform === 'win32' ? 'junction' : 'dir')
}

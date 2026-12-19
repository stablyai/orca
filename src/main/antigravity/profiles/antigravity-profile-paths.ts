import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  FileTooLargeError,
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'

export const ANTIGRAVITY_PROFILES_DIR_NAME = 'antigravity-profiles'
export const ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME = 'antigravity-cli'
export const ANTIGRAVITY_HOST_POINTER_FILE = 'selected-host'
const ACCOUNT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/
const MAX_HOST_POINTER_BYTES = 4096

export class AntigravityProfilePathError extends Error {}

const fail = (message: string): never => {
  throw new AntigravityProfilePathError(message)
}

export const isValidAntigravityAccountId = (id: string): boolean =>
  ACCOUNT_ID_RE.test(id) && id.toLowerCase() !== ANTIGRAVITY_HOST_POINTER_FILE

export const antigravityProfilesRoot = (userDataDir: string): string =>
  userDataDir && isAbsolute(userDataDir)
    ? join(resolve(userDataDir), ANTIGRAVITY_PROFILES_DIR_NAME)
    : fail('Profiles root requires an absolute path')

export const antigravityProfileDir = (userDataDir: string, accountId: string): string =>
  isValidAntigravityAccountId(accountId)
    ? join(antigravityProfilesRoot(userDataDir), accountId)
    : fail(`Invalid account ID: ${accountId}`)

export const antigravityProfileAppDataDir = (profileDir: string): string =>
  join(profileDir, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)

export const antigravityHostPointerPath = (userDataDir: string): string =>
  join(antigravityProfilesRoot(userDataDir), ANTIGRAVITY_HOST_POINTER_FILE)

export const isContainedPath = (root: string, target: string): boolean => {
  const rel = relative(root, target)
  return !rel || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

export const canonicalPath = async (p: string): Promise<string> => {
  const r = resolve(p)
  return fs.realpath(r).catch(async (e: unknown) => {
    if (!isDefinitiveAbsence(e)) {
      throw e
    }
    const parent = dirname(r)
    return parent === r ? r : join(await canonicalPath(parent), basename(r))
  })
}

/** Rejects paths escaping `rootDir` or traversing symlinks at or below `rootDir`. */
export async function assertContainedNonSymlinkPath(
  rootDir: string,
  target: string
): Promise<void> {
  const root = resolve(rootDir)
  const rel = relative(root, resolve(target))
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    fail('Profile path escapes root')
  }
  let cursor = root
  for (const part of ['', ...(rel ? rel.split(sep) : [])]) {
    cursor = part ? join(cursor, part) : cursor
    if ((await lstatIfPresent(cursor))?.isSymbolicLink()) {
      fail(`Profile path contains symlink: ${cursor}`)
    }
  }
}

/** Ensures a managed profile never overlaps `<userHome>/.gemini` in either direction. */
export async function assertDistinctFromExternalGeminiDir(
  profileDir: string,
  userHome: string
): Promise<void> {
  const [a, b] = await Promise.all([
    canonicalPath(profileDir),
    canonicalPath(join(userHome, '.gemini'))
  ])
  if (isContainedPath(a, b) || isContainedPath(b, a)) {
    fail('Managed profile must not overlap ~/.gemini')
  }
}

async function ensurePrivateDir(dirPath: string): Promise<void> {
  const existing = await lstatIfPresent(dirPath)
  const info =
    existing ??
    (await fs.mkdir(dirPath, { recursive: true, mode: 0o700 }),
    await fs.lstat(dirPath, { bigint: true }))
  if (info.isSymbolicLink() || !info.isDirectory()) {
    fail(`Expected directory at ${dirPath}`)
  }
  if (process.platform !== 'win32' && Number(info.mode & 0o777n) !== 0o700) {
    await fs.chmod(dirPath, 0o700)
  }
}

/** Creates and validates `<userData>/antigravity-profiles/<accountId>/antigravity-cli` (`0700`). */
export async function ensureAntigravityProfileDir(
  userDataDir: string,
  accountId: string,
  options?: { userHome?: string }
): Promise<{ profileDir: string; appDataDir: string }> {
  const root = antigravityProfilesRoot(userDataDir)
  const profileDir = antigravityProfileDir(userDataDir, accountId)
  const appDataDir = antigravityProfileAppDataDir(profileDir)
  await assertContainedNonSymlinkPath(resolve(userDataDir), appDataDir)
  const homes = new Set([homedir(), ...(options?.userHome ? [options.userHome] : [])])
  for (const home of homes) {
    await assertDistinctFromExternalGeminiDir(profileDir, home)
  }
  for (const dir of [root, profileDir, appDataDir]) {
    await ensurePrivateDir(dir)
  }
  return { profileDir, appDataDir }
}

/** Atomically writes the host pointer (`<profileDir>` for managed, `""` for System Default). */
export async function writeAntigravityHostPointer(
  userDataDir: string,
  profileDir: string | null
): Promise<string> {
  const baseDir = resolve(userDataDir)
  const root = antigravityProfilesRoot(userDataDir)
  const pointer = antigravityHostPointerPath(userDataDir)
  const value = profileDir === null ? '' : resolve(profileDir)
  if (value) {
    const id = basename(value)
    if (!isValidAntigravityAccountId(id) || join(root, id) !== value) {
      fail('Host pointer must target a managed profile')
    }
    await assertContainedNonSymlinkPath(baseDir, antigravityProfileAppDataDir(value))
    await assertDistinctFromExternalGeminiDir(value, homedir())
  }
  await assertContainedNonSymlinkPath(baseDir, pointer)
  await ensurePrivateDir(root)
  await writeFileDurable(durableWriteTempPath(pointer), pointer, value, 0o600)
  return pointer
}

async function readBoundedPointerText(pointer: string): Promise<string | null> {
  const handle = await fs
    .open(pointer, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
    .catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))
  if (!handle) {
    return null
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      fail('Host pointer is not a regular file')
    }
    if (info.size > MAX_HOST_POINTER_BYTES) {
      return null
    }
    const buf = await readLocalFileBounded(handle, MAX_HOST_POINTER_BYTES, info.size)
    return buf.toString('utf8')
  } catch (e: unknown) {
    if (e instanceof FileTooLargeError) {
      return null
    }
    throw e
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Reads the host pointer with full root/parent/target validation; returns `null` for System Default or forged targets. */
export async function readAntigravityHostPointer(userDataDir: string): Promise<string | null> {
  const baseDir = resolve(userDataDir)
  const root = antigravityProfilesRoot(userDataDir)
  const pointer = antigravityHostPointerPath(userDataDir)
  await assertContainedNonSymlinkPath(baseDir, pointer)
  const entry = await lstatIfPresent(pointer)
  if (!entry) {
    return null
  }
  if (entry.isSymbolicLink() || !entry.isFile()) {
    fail('Host pointer is not a regular file')
  }
  const text = await readBoundedPointerText(pointer)
  const raw = text?.trim()
  if (!raw || !isAbsolute(raw)) {
    return null
  }
  const id = basename(raw)
  if (!isValidAntigravityAccountId(id) || join(root, id) !== raw) {
    return null
  }
  const appDataDir = antigravityProfileAppDataDir(raw)
  const [profileEntry, appEntry] = await Promise.all([
    lstatIfPresent(raw),
    lstatIfPresent(appDataDir)
  ])
  if (
    (profileEntry && (profileEntry.isSymbolicLink() || !profileEntry.isDirectory())) ||
    (appEntry && (appEntry.isSymbolicLink() || !appEntry.isDirectory()))
  ) {
    return null
  }
  const [realRoot, realProfile] = await Promise.all([canonicalPath(root), canonicalPath(raw)])
  if (realProfile === realRoot || !isContainedPath(realRoot, realProfile)) {
    return null
  }
  return raw
}

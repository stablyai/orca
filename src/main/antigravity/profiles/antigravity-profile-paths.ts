import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'

export const ANTIGRAVITY_PROFILES_DIR_NAME = 'antigravity-profiles'
export const ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME = 'antigravity-cli'
export const ANTIGRAVITY_HOST_POINTER_FILE = 'selected-host'
const ACCOUNT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/

export class AntigravityProfilePathError extends Error {}

const fail = (message: string): never => {
  throw new AntigravityProfilePathError(message)
}

export const isValidAntigravityAccountId = (id: string): boolean => ACCOUNT_ID_RE.test(id)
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

const isContained = (root: string, target: string): boolean => {
  const rel = relative(root, target)
  return !rel || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

const canonicalPath = async (p: string): Promise<string> => {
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
  if (isContained(a, b) || isContained(b, a)) {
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
  await assertContainedNonSymlinkPath(root, appDataDir)
  if (options?.userHome) {
    await assertDistinctFromExternalGeminiDir(profileDir, options.userHome)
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
  const root = antigravityProfilesRoot(userDataDir)
  const pointer = antigravityHostPointerPath(userDataDir)
  const value = profileDir === null ? '' : resolve(profileDir)
  if (value) {
    const id = basename(value)
    if (!isValidAntigravityAccountId(id) || join(root, id) !== value) {
      fail('Host pointer must target a managed profile')
    }
    await assertContainedNonSymlinkPath(root, value)
  }
  await assertContainedNonSymlinkPath(root, pointer)
  await ensurePrivateDir(root)
  await writeFileDurable(durableWriteTempPath(pointer), pointer, value, 0o600)
  return pointer
}

/** Reads the host pointer; returns `null` for System Default (empty or missing). */
export async function readAntigravityHostPointer(userDataDir: string): Promise<string | null> {
  const pointer = antigravityHostPointerPath(userDataDir)
  const entry = await lstatIfPresent(pointer)
  return !entry
    ? null
    : entry.isSymbolicLink() || !entry.isFile()
      ? fail('Host pointer is not a regular file')
      : (await fs.readFile(pointer, 'utf8')).trim() || null
}

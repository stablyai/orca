import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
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
export const mkdirPrivate = (dir: string) => fs.mkdir(dir, { recursive: true, mode: 0o700 })
export const writeDurableFile = (target: string, data: string | Buffer, mode: number) =>
  writeFileDurable(durableWriteTempPath(target), target, data, mode)

const isManagedProfilePath = (root: string, candidate: string): boolean =>
  isValidAntigravityAccountId(basename(candidate)) && join(root, basename(candidate)) === candidate

/** Reads a bounded regular file without following symlinks at lstat or open time. */
export async function readRegularNoFollowBounded(filePath: string, limit: number): Promise<Buffer> {
  const pre = await fs.lstat(filePath)
  if (pre.isSymbolicLink() || !pre.isFile()) {
    fail(`Not a regular file: ${filePath}`)
  }
  const handle = await fs.open(filePath, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      fail(`Not a regular file: ${filePath}`)
    }
    if (info.size > limit) {
      throw new FileTooLargeError(`File exceeds ${limit} byte limit`)
    }
    return await readLocalFileBounded(handle, limit, info.size)
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Rejects paths escaping `rootDir` or traversing symlinks at or below `rootDir`. */
export async function assertContainedNonSymlinkPath(rootDir: string, target: string) {
  const [root, resolvedTarget] = [resolve(rootDir), resolve(target)]
  if (!isDescendantOrEqualExact(resolvedTarget, root)) {
    fail('Profile path escapes root')
  }
  const rel = relative(root, resolvedTarget)
  let cursor = root
  for (const part of ['', ...(rel ? rel.split(sep) : [])]) {
    cursor = part ? join(cursor, part) : cursor
    if ((await lstatIfPresent(cursor))?.isSymbolicLink()) {
      fail(`Profile path contains symlink: ${cursor}`)
    }
  }
}

async function canonicalOrNull(targetPath: string): Promise<string | null> {
  const absolute = resolve(targetPath)
  try {
    return await fs.realpath(absolute)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return null
    }
  }
  let cursor = absolute
  while (true) {
    const info = await lstatIfPresent(cursor).catch(() => null)
    if (info === null) {
      return null
    }
    if (info) {
      const real = await fs.realpath(cursor).catch(() => null)
      return real === null ? null : join(real, relative(cursor, absolute))
    }
    const parent = dirname(cursor)
    if (parent === cursor) {
      return absolute
    }
    cursor = parent
  }
}

async function overlapsExternalGeminiDir(candidate: string, userHome: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    canonicalOrNull(candidate),
    canonicalOrNull(join(userHome, '.gemini'))
  ])
  return (
    a === null || b === null || isDescendantOrEqualExact(b, a) || isDescendantOrEqualExact(a, b)
  )
}

async function overlapsAnyExternalGeminiDir(
  candidate: string,
  userHome?: string
): Promise<boolean> {
  for (const home of new Set([homedir(), ...(userHome ? [userHome] : [])])) {
    if (await overlapsExternalGeminiDir(candidate, home)) {
      return true
    }
  }
  return false
}

/** Ensures a managed profile never overlaps `<userHome>/.gemini` in either direction. */
export async function assertDistinctFromExternalGeminiDir(profileDir: string, userHome: string) {
  if (await overlapsExternalGeminiDir(profileDir, userHome)) {
    fail('Managed profile must not overlap ~/.gemini')
  }
}

async function assertDistinctFromExternalGeminiDirs(target: string, userHome?: string) {
  if (await overlapsAnyExternalGeminiDir(target, userHome)) {
    fail('Managed profile must not overlap ~/.gemini')
  }
}

async function ensurePrivateDir(dirPath: string) {
  const info =
    (await lstatIfPresent(dirPath)) ??
    (await mkdirPrivate(dirPath), await fs.lstat(dirPath, { bigint: true }))
  if (info.isSymbolicLink() || !info.isDirectory()) {
    fail(`Expected directory at ${dirPath}`)
  }
  if (process.platform !== 'win32' && Number(info.mode & 0o777n) !== 0o700) {
    await fs.chmod(dirPath, 0o700)
  }
}

export async function ensureAntigravityProfileDir(
  userDataDir: string,
  accountId: string,
  options?: { userHome?: string }
): Promise<{ profileDir: string; appDataDir: string }> {
  const root = antigravityProfilesRoot(userDataDir)
  const profileDir = antigravityProfileDir(userDataDir, accountId)
  const appDataDir = antigravityProfileAppDataDir(profileDir)
  await assertContainedNonSymlinkPath(resolve(userDataDir), appDataDir)
  await assertDistinctFromExternalGeminiDirs(root, options?.userHome)
  await assertDistinctFromExternalGeminiDirs(profileDir, options?.userHome)
  for (const dir of [root, profileDir, appDataDir]) {
    await ensurePrivateDir(dir)
  }
  return { profileDir, appDataDir }
}

async function resolvePointerContext(userDataDir: string) {
  const [baseDir, root] = [resolve(userDataDir), antigravityProfilesRoot(userDataDir)]
  const pointer = antigravityHostPointerPath(userDataDir)
  await assertContainedNonSymlinkPath(baseDir, pointer)
  return { baseDir, root, pointer }
}

/** Atomically writes the host pointer (`<profileDir>` for managed, `""` for System Default). */
export async function writeAntigravityHostPointer(
  userDataDir: string,
  profileDir: string | null,
  options?: { userHome?: string }
) {
  const { baseDir, root, pointer } = await resolvePointerContext(userDataDir)
  await assertDistinctFromExternalGeminiDirs(root, options?.userHome)
  const value = profileDir === null ? '' : resolve(profileDir)
  if (value) {
    if (!isManagedProfilePath(root, value)) {
      fail('Host pointer must target a managed profile')
    }
    await assertContainedNonSymlinkPath(baseDir, antigravityProfileAppDataDir(value))
    await assertDistinctFromExternalGeminiDirs(value, options?.userHome)
  }
  await ensurePrivateDir(root)
  await writeDurableFile(pointer, value, 0o600)
  return pointer
}

/** Reads the host pointer with full validation; returns `null` for System Default or invalid targets. */
export async function readAntigravityHostPointer(
  userDataDir: string,
  options?: { userHome?: string }
): Promise<string | null> {
  const { root, pointer } = await resolvePointerContext(userDataDir)
  if (await overlapsAnyExternalGeminiDir(root, options?.userHome)) {
    return null
  }
  const entry = await lstatIfPresent(pointer)
  if (!entry) {
    return null
  }
  if (!entry.isFile()) {
    fail('Host pointer is not a regular file')
  }
  const bytes = await readRegularNoFollowBounded(pointer, MAX_HOST_POINTER_BYTES).catch(
    (e: unknown) =>
      isDefinitiveAbsence(e) || e instanceof FileTooLargeError ? null : Promise.reject(e)
  )
  const raw = bytes?.toString('utf8').trim()
  if (!raw || !isAbsolute(raw) || !isManagedProfilePath(root, raw)) {
    return null
  }
  const app = antigravityProfileAppDataDir(raw)
  const [pEntry, aEntry] = await Promise.all([lstatIfPresent(raw), lstatIfPresent(app)])
  if (
    !pEntry ||
    !aEntry ||
    pEntry.isSymbolicLink() ||
    aEntry.isSymbolicLink() ||
    !pEntry.isDirectory() ||
    !aEntry.isDirectory()
  ) {
    return null
  }
  if (
    (await overlapsAnyExternalGeminiDir(raw, options?.userHome)) ||
    (await overlapsAnyExternalGeminiDir(app, options?.userHome))
  ) {
    return null
  }
  const [realRoot, realProfile, realApp] = await Promise.all([
    canonicalOrNull(root),
    canonicalOrNull(raw),
    canonicalOrNull(app)
  ])
  return realRoot !== null &&
    realProfile !== null &&
    realApp !== null &&
    realProfile !== realRoot &&
    isDescendantOrEqualExact(realProfile, realRoot) &&
    realApp !== realProfile &&
    isDescendantOrEqualExact(realApp, realProfile)
    ? raw
    : null
}

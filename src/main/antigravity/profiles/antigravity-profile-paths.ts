import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { generationCache, readPrivateBytes } from '../antigravity-private-file'
import type { BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { openDirectory, type DirectoryHandle } from '../../../shared/open-directory'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  isDescendantOrEqualExact as within,
  isENOENT
} from '../../filesystem/local-file-io/filesystem-path-containment'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'

export const ANTIGRAVITY_PROFILES_DIR_NAME = 'antigravity-profiles'
export const ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME = 'antigravity-cli'
export const ANTIGRAVITY_HOST_POINTER_FILE = 'selected-host'
const ACCOUNT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/
export const SYSTEM_DEFAULT = 'system-default\n'
const MAX_HOST_POINTER_BYTES = 4096

export class AntigravityProfilePathError extends Error {}
const fail = (message: string): never => {
  throw new AntigravityProfilePathError(message)
}
export const isValidAntigravityAccountId = (id: string): boolean =>
  ACCOUNT_ID_RE.test(id) && !/^(?:selected-host|con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)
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

function assertPrivate(info: BigIntStats, directory: boolean) {
  if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n) {
    fail('Unexpected profile entry')
  }
  if (
    process.platform !== 'win32' &&
    (Number(info.uid) !== process.getuid?.() || (info.mode & 0o077n) !== 0n)
  ) {
    fail('Profile entry is not private')
  }
}

export async function readPrivate(
  path: string,
  entry: BigIntStats,
  limit = MAX_HOST_POINTER_BYTES
) {
  assertPrivate(entry, false)
  const bytes = await readPrivateBytes(path, entry, limit)
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
}

const names = generationCache<Set<string>>()

// Only missing components may be projected. A dangling link has an entry but no real path.
async function canonicalPath(target: string) {
  const absolute = resolve(target)
  let cursor = absolute
  while (true) {
    try {
      await fs.lstat(cursor)
      break
    } catch (error) {
      if (!isENOENT(error) || dirname(cursor) === cursor) {
        throw error
      }
      cursor = dirname(cursor)
    }
  }
  const existing = await fs.realpath(cursor)
  const path = join(existing, relative(cursor, absolute))
  return {
    path: process.platform === 'linux' ? path : path.normalize('NFC').toLowerCase(),
    existing,
    identity: cursor === absolute ? await fs.stat(existing, { bigint: true }) : null
  }
}

// Linux casefold mounts can preserve alternate spellings through realpath.
async function hasAncestor(cursor: string, base: BigIntStats | null) {
  if (!base) {
    return false
  }
  while (true) {
    const info = await fs.stat(cursor, { bigint: true })
    if (info.dev === base.dev && info.ino === base.ino) {
      return true
    }
    const parent = dirname(cursor)
    if (parent === cursor) {
      return false
    }
    cursor = parent
  }
}

export async function assertOutsideGemini(root: string, userHome?: string) {
  const canonical = await canonicalPath(root).catch(() => fail('Unresolvable private root'))
  for (const home of new Set([homedir(), userHome ?? homedir()])) {
    const external = await canonicalPath(join(home, '.gemini')).catch(() =>
      fail('Unresolvable ~/.gemini')
    )
    if (
      within(external.path, canonical.path) ||
      within(canonical.path, external.path) ||
      (await hasAncestor(canonical.existing, external.identity)) ||
      (await hasAncestor(external.existing, canonical.identity))
    ) {
      fail('Private directories must not overlap ~/.gemini')
    }
  }
}

export async function profileContext(userDataDir: string, userHome?: string) {
  const root = antigravityProfilesRoot(userDataDir)
  const base = await lstatIfPresent(resolve(userDataDir))
  if (base && !base.isDirectory()) {
    fail('Invalid user data directory')
  }
  await assertOutsideGemini(root, userHome)
  const entry = await lstatIfPresent(root)
  if (entry) {
    assertPrivate(entry, true)
  }
  return { root, pointer: antigravityHostPointerPath(userDataDir) }
}

export async function privateDirectory(path: string, create: boolean) {
  const entry = await lstatIfPresent(path)
  if (create && !entry) {
    await fs.mkdir(path, { recursive: true, mode: 0o700 })
  }
  if (!entry && !create) {
    fail('Missing profile directory')
  }
  assertPrivate(entry ?? (await fs.lstat(path, { bigint: true })), true)
}

async function validateProfile(root: string, profileDir: string, create = false) {
  const accountId = basename(profileDir)
  if (
    !isValidAntigravityAccountId(accountId) ||
    join(root, accountId) !== profileDir ||
    Buffer.byteLength(profileDir) > MAX_HOST_POINTER_BYTES
  ) {
    fail('Invalid managed profile path')
  }
  await privateDirectory(profileDir, create)
  const info = await fs.lstat(root, { bigint: true })
  assertPrivate(info, true)
  const entries = await names(root, info, async () => new Set((await fs.readdir(root)).sort()))
  if (!entries.has(accountId)) {
    fail('Aliased profile name')
  }
  await privateDirectory(antigravityProfileAppDataDir(profileDir), create)
  return accountId
}

export async function ensureAntigravityProfileDir(
  userDataDir: string,
  accountId: string,
  options?: { userHome?: string }
) {
  const profileDir = antigravityProfileDir(userDataDir, accountId)
  return withAntigravityProfileLock(profileDir, async () => {
    const { root } = await profileContext(userDataDir, options?.userHome)
    await privateDirectory(root, true)
    await reclaimRetired(root)
    await validateProfile(root, profileDir, true)
    return { profileDir, appDataDir: antigravityProfileAppDataDir(profileDir) }
  })
}

export async function writeAntigravityHostPointer(
  userDataDir: string,
  profileDir: string | null,
  options?: { userHome?: string; unavailable?: boolean }
) {
  const { root, pointer } = await profileContext(userDataDir, options?.userHome)
  if (profileDir !== null && !options?.unavailable) {
    await validateProfile(root, profileDir)
  }
  const existing = await lstatIfPresent(pointer)
  if (existing) {
    assertPrivate(existing, false)
  }
  await privateDirectory(root, true)
  await writeFileDurable(
    durableWriteTempPath(pointer),
    pointer,
    options?.unavailable ? 'sign-in-required' : (profileDir ?? SYSTEM_DEFAULT),
    0o600
  )
  return pointer
}

export type AntigravityHostPointer =
  | { kind: 'system-default' }
  | { kind: 'managed'; accountId: string; profileDir: string }
  | { kind: 'invalid'; reason: string }

export async function readAntigravityHostPointer(
  userDataDir: string,
  options?: { userHome?: string }
): Promise<AntigravityHostPointer> {
  try {
    const { root, pointer } = await profileContext(userDataDir, options?.userHome)
    const entry = await lstatIfPresent(pointer)
    const profileDir = entry ? await readPrivate(pointer, entry) : SYSTEM_DEFAULT
    if (profileDir === SYSTEM_DEFAULT) {
      return { kind: 'system-default' }
    }
    const accountId = await validateProfile(root, profileDir)
    return { kind: 'managed', accountId, profileDir }
  } catch (error) {
    return {
      kind: 'invalid',
      reason:
        error instanceof AntigravityProfilePathError
          ? error.message
          : 'Unreadable or stale host pointer'
    }
  }
}

const queues = new Map<string, Promise<void>>()
export const withAntigravityProfileLock = <T>(dir: string, operation: () => Promise<T>) =>
  runKeyedSerializedOperation(queues, dir, operation)

export async function profileDirectoryIdentity(dir: string) {
  const entry = await fs.lstat(dir, { bigint: true })
  assertPrivate(entry, true)
  return [entry.dev, entry.ino, entry.birthtimeNs].join('-')
}

export const pendingPath = (dir: string) => join(dir, '.orca-pending-commit.json')
export async function assertCommitted(dir: string) {
  if (await lstatIfPresent(pendingPath(dir))) {
    fail('Pending Antigravity sign-in.')
  }
}
export async function pendingCommit(dir: string, id: string) {
  const path = pendingPath(dir)
  const entry = await lstatIfPresent(path)
  if (!entry) {
    return
  }
  const contents = await readPrivate(path, entry)
  if (JSON.parse(contents)?.accountId !== id) {
    fail('Invalid pending sign-in.')
  }
  return contents
}

let cursor: DirectoryHandle | undefined
const reclaimRetired = (root: string) =>
  runKeyedSerializedOperation(queues, 'reclaim', async () => {
    const scan = cursor?.path === root ? cursor : await openDirectory(root)
    await (cursor !== scan ? cursor?.close() : undefined)
    cursor = undefined
    try {
      for (let i = 0; i < 16; i++) {
        const entry = await scan.read()
        if (!entry) {
          return
        }
        const match = /^\.login-[a-z0-9]{6}\.discard-(\d+-\d+-\d+)$/i.exec(entry.name)
        const path = match && join(root, entry.name)
        const stale = path && (await profileDirectoryIdentity(path).catch(() => null)) === match[1]
        await (stale ? fs.rm(path, { recursive: true, force: true }).catch(() => {}) : undefined)
      }
      cursor = scan
    } finally {
      await (!cursor ? scan.close() : undefined)
    }
  })

export async function reserveAntigravityProfile(userDataDir: string, userHome: string) {
  const { root } = await profileContext(userDataDir, userHome)
  await privateDirectory(root, true)
  await reclaimRetired(root)
  const id = profileDirectoryIdentity
  const [parent, dir] = [await id(root), await fs.mkdtemp(join(root, '.login-'))]
  const appDir = antigravityProfileAppDataDir(dir)
  const seen: { dir?: string; cli?: string; cliCreated?: boolean } = {}
  const same = async (path: string, expect?: string) => (await id(path)) === expect || !expect
  const check = async (path: string, app = false) => {
    await profileContext(userDataDir, userHome)
    const ok = (await id(root)) === parent && (await same(path, seen.dir))
    const valid = ok && (!app || (await same(antigravityProfileAppDataDir(path), seen.cli)))
    return void (valid || fail('Sign-in directory was replaced'))
  }
  try {
    const created = (seen.dir = await id(dir))
    seen.cliCreated = await fs.mkdir(appDir, { mode: 0o700 }).then(() => true)
    seen.cli = await id(appDir)
    const assertReserved = (path = dir) => check(path, true)
    await assertReserved()
    return { dir, assertReserved, retired: `${dir}.discard-${created}` }
  } catch (error) {
    const drop = (path: string, app = false) => check(dir, app).then(() => fs.rmdir(path))
    await (seen.cliCreated ? drop(appDir, true).catch(() => {}) : undefined)
    await drop(dir).catch(() => {})
    throw error
  }
}

export async function requireAntigravityProfile(userDataDir: string, id: string, userHome: string) {
  const profileDir = antigravityProfileDir(userDataDir, id)
  await validateProfile((await profileContext(userDataDir, userHome)).root, profileDir)
  return profileDir
}

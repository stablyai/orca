import assert from 'node:assert/strict'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { privateEntry, readPrivateBytes } from '../../antigravity/antigravity-private-file'
import * as paths from '../../antigravity/profiles/antigravity-profile-paths'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import { canonicalizeAgentTrustPath } from './agent-trust-path-canonicalization'

const MAX_SETTINGS_BYTES = 1024 * 1024
const PINNED_FLAGS = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0)
const stamp = (e?: BigIntStats) => e && [e.dev, e.ino, e.mtimeNs, e.ctimeNs, e.size].join('-')

export const managedAntigravitySettingsPath = (userDataDir: string, accountId: string): string =>
  join(
    paths.antigravityProfileAppDataDir(paths.antigravityProfileDir(userDataDir, accountId)),
    'settings.json'
  )

function readTrustedWorkspaces(config: Record<string, unknown>): string[] {
  const raw = config.trustedWorkspaces
  if (raw === undefined) {
    return []
  }
  assert(
    Array.isArray(raw) && raw.every((x): x is string => typeof x === 'string'),
    'Malformed Antigravity trustedWorkspaces setting.'
  )
  return raw
}

function assertInsideRoot(realRoot: string, realTarget: string): void {
  const rel = relative(realRoot, realTarget)
  assert(rel && !rel.startsWith('..') && !isAbsolute(rel), 'Profile directory escapes root.')
}

async function openPinnedAppDir(profileDir: string, identity: string) {
  const appName = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
  const realHome = await realpath(profileDir)
  const verifyHome = async (openedPath: string) => {
    const { dev, ino, birthtimeNs } = await stat(openedPath, { bigint: true })
    assert.equal([dev, ino, birthtimeNs].join('-'), identity)
    assert.equal(await paths.profileDirectoryIdentity(profileDir), identity)
  }
  if (process.platform === 'linux') {
    const homeFd = await open(realHome, PINNED_FLAGS)
    try {
      await verifyHome(`/proc/self/fd/${homeFd.fd}`)
      const appFd = await open(join(`/proc/self/fd/${homeFd.fd}`, appName), PINNED_FLAGS)
      return {
        dirPath: `/proc/self/fd/${appFd.fd}`,
        assertStillContained: async () => undefined,
        close: () => appFd.close().catch(() => undefined)
      }
    } finally {
      await homeFd.close().catch(() => undefined)
    }
  }
  await verifyHome(realHome)
  const stepPath = join(realHome, appName)
  const step = await lstat(stepPath)
  assert(!step.isSymbolicLink() && step.isDirectory(), 'Invalid Antigravity app directory.')
  const resolved = await realpath(stepPath)
  assertInsideRoot(realHome, resolved)
  assert.equal(await realFolderUnderRoot(realHome, realHome, [appName]), 'real')
  const pinnedStats = await lstat(resolved, { bigint: true })
  return {
    dirPath: resolved,
    assertStillContained: async () => {
      const cur = await lstat(stepPath, { bigint: true })
      assert(
        !cur.isSymbolicLink() &&
          cur.isDirectory() &&
          cur.dev === pinnedStats.dev &&
          cur.ino === pinnedStats.ino
      )
      assertInsideRoot(realHome, await realpath(stepPath))
    },
    close: async () => undefined
  }
}

type Plan<T> =
  | { changed: false; value: T }
  | { changed: true; next: Record<string, unknown>; value: T }

async function updateManagedSettings<T>(
  userDataDir: string,
  accountId: string,
  createMissing: boolean,
  transform: (config: Record<string, unknown>) => Plan<T>,
  expectedProfileDir?: string
) {
  const profileDir = await paths.requireAntigravityProfile(userDataDir, accountId, homedir())
  if (expectedProfileDir !== undefined) {
    assert.equal(profileDir, expectedProfileDir, 'Unexpected Antigravity profile directory.')
  }
  await paths.assertCommitted(profileDir)
  const identity = await paths.profileDirectoryIdentity(profileDir)
  const pinned = await openPinnedAppDir(profileDir, identity)
  try {
    const file = join(pinned.dirPath, 'settings.json')
    const logicalAppDir = paths.antigravityProfileAppDataDir(profileDir)
    const settingsPath = join(logicalAppDir, 'settings.json')
    const parent = await stat(pinned.dirPath, { bigint: true })
    const verify = async () => {
      await pinned.assertStillContained()
      const actual = await privateEntry(logicalAppDir)
      assert(actual?.isDirectory() && actual.dev === parent.dev && actual.ino === parent.ino)
      assert.equal(await paths.profileDirectoryIdentity(profileDir), identity)
      await paths.assertCommitted(profileDir)
    }
    await verify()
    const entry = await privateEntry(file)
    if (!entry && !createMissing) {
      return { missing: true as const, settingsPath }
    }
    if (entry && process.platform !== 'win32') {
      assert.equal(Number(entry.uid), process.getuid?.(), 'Settings file is not owned by user.')
    }
    const raw = entry
      ? (await readPrivateBytes(file, entry, MAX_SETTINGS_BYTES)).toString('utf8')
      : '{}'
    const parsed: unknown = parseJsonWithoutByteOrderMark(raw)
    assert(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed),
      'Malformed Antigravity profile settings.'
    )
    const plan = transform(Object.fromEntries(Object.entries(parsed)))
    if (!plan.changed) {
      return { missing: false as const, settingsPath, value: plan.value }
    }
    const [profileStamp, fileStamp] = [stamp(await privateEntry(profileDir)), stamp(entry)]
    await verify()
    const valid = async () => {
      await verify()
      assert.equal(stamp(await privateEntry(profileDir)), profileStamp)
      assert.equal(stamp(await privateEntry(file)), fileStamp)
      return true
    }
    const serialized = `${JSON.stringify(plan.next, null, 2)}\n`
    assert(
      await writeFileDurableIfCurrent(durableWriteTempPath(file), file, serialized, valid, 0o600),
      'Antigravity profile settings changed before publication.'
    )
    await verify()
    return { missing: false as const, settingsPath, value: plan.value }
  } finally {
    await pinned.close()
  }
}

export async function grantManagedAntigravityWorkspaceTrust(args: {
  userDataDir: string
  accountId: string
  profileDir: string
  workspacePath: string
}): Promise<{ settingsPath: string; entry: string } | null> {
  const entry = canonicalizeAgentTrustPath(args.workspacePath)
  const res = await updateManagedSettings(
    args.userDataDir,
    args.accountId,
    true,
    (config) => {
      const existing = readTrustedWorkspaces(config)
      return existing.some((item) => canonicalizeAgentTrustPath(item) === entry)
        ? { changed: false, value: null }
        : {
            changed: true,
            next: { ...config, trustedWorkspaces: [...existing, entry] },
            value: entry
          }
    },
    args.profileDir
  )
  return !res.missing && res.value ? { settingsPath: res.settingsPath, entry: res.value } : null
}

export async function removeManagedAntigravityWorkspaceTrust(args: {
  userDataDir: string
  accountId: string
  writtenEntry: string
}): Promise<'missing' | 'unchanged' | 'removed'> {
  const res = await updateManagedSettings(args.userDataDir, args.accountId, false, (config) => {
    const existing = readTrustedWorkspaces(config)
    const remaining = existing.filter((item) => item !== args.writtenEntry)
    return remaining.length === existing.length
      ? { changed: false, value: 'unchanged' as const }
      : {
          changed: true,
          next: { ...config, trustedWorkspaces: remaining },
          value: 'removed' as const
        }
  })
  return res.missing ? 'missing' : res.value
}

import assert from 'node:assert/strict'
import { constants, type BigIntStats } from 'node:fs'
import { open, realpath, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { privateEntry, readPrivateBytes } from '../../antigravity/antigravity-private-file'
import * as paths from '../../antigravity/profiles/antigravity-profile-paths'
import { syncDirectory } from '../../filesystem/durable-file-write'
import { randomUUID } from 'node:crypto'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES as limit } from '../../antigravity/antigravity-cli-settings'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'

const canonicalPath = (path: string) => realpath(path).catch(() => path)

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

async function rejectAlias(path: string, target?: BigIntStats) {
  const entry = await stat(path, { bigint: true }).catch(async (error: unknown) => {
    if (!isENOENT(error)) {
      throw error
    }
    assert(!(await privateEntry(path)), 'Unresolved settings alias.')
  })
  assert(
    !entry || !target || entry.dev !== target.dev || entry.ino !== target.ino,
    'External settings alias.'
  )
}

async function publish(file: string, dir: string, serialized: string, verify: () => Promise<void>) {
  assert(Buffer.byteLength(serialized, 'utf8') <= limit, 'Settings too large.')
  const temp = `${file}.${randomUUID()}.tmp`
  const handle = await open(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
    0o600
  )
  let published = false
  try {
    await handle.writeFile(serialized)
    await handle.sync()
    const staged = await handle.stat({ bigint: true })
    assert(
      staged.isFile() &&
        staged.nlink === 1n &&
        Number(staged.size) === Buffer.byteLength(serialized)
    )
    published = await renameFileWithWindowsRetryAsync(temp, file, async () => {
      await verify()
      assert.equal(stamp(await privateEntry(temp)), stamp(staged))
      return true
    })
    await syncDirectory(dir)
  } finally {
    try {
      if (!published) {
        const staged = await handle.stat({ bigint: true })
        if (stamp(await privateEntry(temp)) === stamp(staged)) {
          await unlink(temp).catch(() => {})
        }
      }
    } finally {
      await handle.close()
    }
  }
}

async function editSettings(
  profileDir: string,
  entry: string,
  grant: boolean,
  checkRoot: () => Promise<void>
) {
  await paths.assertCommitted(profileDir)
  const identity = await paths.profileDirectoryIdentity(profileDir)
  const app = paths.antigravityProfileAppDataDir(profileDir)
  const realHome = await realpath(profileDir)
  const name = paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
  await paths.privateDirectory(app, false)
  assert.equal(await realFolderUnderRoot(realHome, realHome, [name]), 'real')
  const handle = process.platform === 'linux' ? await open(app, PINNED_FLAGS) : null
  try {
    const dir = handle ? `/proc/self/fd/${handle.fd}` : join(realHome, name)
    const parent = await stat(dir, { bigint: true })
    const file = join(dir, 'settings.json')
    const external = join(homedir(), '.gemini', name)
    const verify = async () => {
      await checkRoot()
      assert.equal(await paths.profileDirectoryIdentity(profileDir), identity)
      await paths.assertCommitted(profileDir)
      const actual = await privateEntry(app)
      assert(actual?.isDirectory() && actual.dev === parent.dev && actual.ino === parent.ino)
      assert.equal(await realpath(dir), join(realHome, name))
      await rejectAlias(external, parent)
    }
    await verify()
    const before = await privateEntry(file)
    if (!before && !grant) {
      return true
    }
    if (before && process.platform !== 'win32') {
      assert.equal(Number(before.uid), process.getuid?.())
    }
    const raw = before
      ? new TextDecoder('utf-8', { fatal: true }).decode(
          await readPrivateBytes(file, before, limit)
        )
      : '{}'
    const parsed: unknown = parseJsonWithoutByteOrderMark(raw)
    assert(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed),
      'Malformed Antigravity profile settings.'
    )
    const config = Object.fromEntries(Object.entries(parsed))
    const existing = readTrustedWorkspaces(config)
    if (grant) {
      for (const item of existing) {
        if (item === entry || (await canonicalPath(item)) === entry) {
          return false
        }
      }
    }
    const trustedWorkspaces = grant
      ? [...existing, entry]
      : existing.filter((item) => item !== entry)
    if (trustedWorkspaces.length === existing.length) {
      return false
    }
    const serialized = `${JSON.stringify({ ...config, trustedWorkspaces }, null, 2)}\n`
    const profileStamp = stamp(await privateEntry(profileDir))
    const validate = async () => {
      await verify()
      await rejectAlias(join(external, 'settings.json'), before)
      assert.equal(stamp(await privateEntry(profileDir)), profileStamp)
      assert.equal(stamp(await privateEntry(file)), stamp(before))
    }
    await validate()
    await publish(file, dir, serialized, validate)
    await verify()
    return true
  } finally {
    await handle?.close()
  }
}

export async function grantManagedAntigravityWorkspaceTrust(args: {
  userDataDir: string
  accountId: string
  profileDir: string
  workspacePath: string
}): Promise<{ settingsPath: string; entry: string } | null> {
  const entry = await canonicalPath(args.workspacePath)
  const profile = await paths.requireAntigravityProfile(args.userDataDir, args.accountId, homedir())
  assert.equal(profile, args.profileDir)
  const root = paths.antigravityProfilesRoot(args.userDataDir)
  const identity = await paths.profileDirectoryIdentity(root)
  const changed = await editSettings(profile, entry, true, async () =>
    assert.equal(await paths.profileDirectoryIdentity(root), identity)
  )
  return changed
    ? { settingsPath: managedAntigravitySettingsPath(args.userDataDir, args.accountId), entry }
    : null
}

export async function removeManagedAntigravityWorkspaceTrust(
  profileDir: string,
  written: string,
  checkRoot: () => Promise<void>
) {
  return editSettings(profileDir, written, false, checkRoot)
}

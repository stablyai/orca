import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { decodeMountInfoField } from '../wsl/filesystem/wsl-guest-drive-mountinfo'
import { lstat, readdirWithFileTypes, readUtf8File, realpath } from './asar-transparent-fs'
import { describeRemovalFailure } from './host-tree-removal-failure'

const FOLDER_CHECK_BATCH = 32
const MOUNT_LIST_TIMEOUT_MS = 5_000
const PERMISSION_CODES = new Set(['EACCES', 'EPERM', 'EROFS'])

/**
 * Every mount point, from the system's own list: a dropped drive never answers a look at the folder
 * itself. Empty when the list cannot be read, so that alone never stops a delete.
 */
export async function readMountPoints(): Promise<string[]> {
  if (process.platform === 'linux') {
    const mountInfo = await readUtf8File('/proc/self/mountinfo').catch(() => '')
    return mountInfo.split('\n').map((line) => decodeMountInfoField(line.split(' ')[4] ?? ''))
  }
  if (process.platform === 'darwin') {
    const mounts = await runProcess({
      program: '/sbin/mount',
      args: [],
      timeoutMs: MOUNT_LIST_TIMEOUT_MS
    }).catch(() => null)
    return Array.from(mounts?.stdout.matchAll(/ on (\/.*) \([^(]*\)$/gm) ?? [], (match) => match[1])
  }
  return []
}

// A path too long to read is not a refusal: the recovery after Git's own failure deletes it.
function isNothingToRead(error: unknown): boolean {
  return isDefinitiveAbsence(error) || getErrorCode(error) === 'ENAMETOOLONG'
}

function unreadableFolderError(folder: string, error: unknown): Error {
  return new Error(
    `${folder} could not be read (${getErrorCode(error) ?? 'unknown error'}), so Orca deleted nothing. Check its permissions and its drive, then delete again.`,
    { cause: error }
  )
}

async function assertEntryRemovable(path: string): Promise<void> {
  try {
    await access(dirname(path), constants.W_OK | constants.X_OK)
  } catch (error) {
    if (isNothingToRead(error)) {
      return
    }
    if (!PERMISSION_CODES.has(getErrorCode(error) ?? '')) {
      throw unreadableFolderError(dirname(path), error)
    }
    const denied = new Error(`EACCES: permission denied, unlink '${path}'`, { cause: error })
    throw describeRemovalFailure(Object.assign(denied, { code: 'EACCES', path, syscall: 'unlink' }))
  }
}

async function readUnlessGone<T>(path: string, read: Promise<T>): Promise<T | null> {
  return read.catch((error: unknown) => {
    if (isNothingToRead(error)) {
      return null
    }
    throw unreadableFolderError(path, error)
  })
}

/**
 * Throws if something would stop a recursive delete of `root` partway, such as a folder a container
 * left owned by another user, or would make it delete files elsewhere: a mounted drive, or a link to
 * another checkout. Git deletes files, `.git` and its worktree entry even then. Only reads.
 * `skipFolders` leaves out the walk, so it can run before Git without opening any folder.
 */
export async function ensureCheckoutDeletable(
  root: string,
  options: { mounts?: Promise<string[]>; skipLink?: boolean; skipFolders?: boolean } = {}
): Promise<void> {
  // Native Windows delete checks open handles instead, and the host cannot read WSL permissions.
  if (process.platform === 'win32') {
    return
  }
  const parent = dirname(root)
  const realParent = await readUnlessGone(parent, realpath(parent))
  if (realParent === null) {
    return
  }
  // Before anything touches `root`, which may itself be a drive that no longer answers.
  const realRoot = join(realParent, basename(root))
  const mount = (await (options.mounts ?? readMountPoints())).find(
    (point) => point === realRoot || point.startsWith(`${realRoot}/`)
  )
  if (mount !== undefined) {
    throw new Error(
      `${mount} is a mounted drive, so Orca deleted nothing. Unmount it, then delete again.`
    )
  }
  const checkout = await readUnlessGone(root, lstat(root))
  if (checkout === null) {
    return
  }
  if (checkout.isSymbolicLink()) {
    if (!options.skipLink && (await readUnlessGone(root, lstat(join(root, '.git'))))) {
      throw new Error(
        `${root} is a link to another checkout, so Orca deleted nothing. Remove the link or move the folder back, then delete again.`
      )
    }
    return
  }
  if (options.skipFolders) {
    return
  }
  await assertEntryRemovable(root)
  const pending = [root]
  const checkFolder = async (folder: string): Promise<void> => {
    const entries = (await readUnlessGone(folder, readdirWithFileTypes(folder))) ?? []
    // An empty folder needs write access to its parent only.
    if (entries.length > 0) {
      await assertEntryRemovable(join(folder, entries[0].name))
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        pending.push(join(folder, entry.name))
      }
    }
  }
  while (pending.length > 0) {
    await Promise.all(pending.splice(-FOLDER_CHECK_BATCH).map(checkFolder))
  }
}

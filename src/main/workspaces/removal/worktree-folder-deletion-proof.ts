import { lstat, readFile, readlink, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import {
  hostPathKey,
  readWorktreeAdminDirectories,
  type WorktreeAdminDirectory
} from '#shared/git/worktrees/git-worktree-admin'
import { readCheckoutMetadata } from '../../filesystem/checkout-marker-file'
import { readGitIndexDevices } from '../../git/worktrees/removal/git-index-devices'
import { buildWorktreeAdminOptions } from '../../git/worktrees/catalog/worktree-admin-options'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { localWorktreeDirectoryEmptiness } from '../catalog/local-worktree-path-presence'
import type { LocalWorktreeFilesystemOptions } from './local-worktree-filesystem'

type Folder = { path: string; device: bigint }
type AdminOptions = ReturnType<typeof buildWorktreeAdminOptions>['adminOptions']

// Drives come and go directly under these, so a missing child is no sign of deletion.
const MOUNT_ROOT = /^\/(?:|volumes|mnt|(?:run\/)?media(?:\/[^/]+)?)$/i
const MAX_LINKS = 40

/** For a missing worktree folder: true only when its drive is there without it. May throw when unreadable. */
export async function isWorktreeFolderProvenDeleted(
  worktree: { path: string; head: string },
  repoPath: string,
  options: LocalWorktreeFilesystemOptions = {}
): Promise<boolean> {
  if (isWslBackedPath(worktree.path)) {
    // A distro's own disk is there whenever it answers; drives are mounted under /mnt.
    const guestPath = parseWslUncPath(worktree.path)?.linuxPath
    return guestPath !== undefined && !/^\/mnt(?:\/|$)/.test(guestPath)
  }
  const nearest = await nearestExistingFolder(dirname(worktree.path))
  if (!nearest || MOUNT_ROOT.test(nearest.path)) {
    return false
  }
  // Any other drive may be a different one that took over the path and the device number.
  if (nearest.device !== (await stat(repoPath, { bigint: true })).dev) {
    return false
  }
  const { adminOptions } = buildWorktreeAdminOptions(repoPath, options)
  const records = await readWorktreeAdminDirectories(repoPath, adminOptions, true)
  const key = hostPathKey(worktree.path)
  const isOwn = (record: WorktreeAdminDirectory): boolean =>
    record.worktreePath !== undefined && hostPathKey(record.worktreePath) === key
  const own = records.filter(isOwn)
  if (own.length !== 1) {
    return false
  }
  const hashBytes = worktree.head.length === 64 ? 32 : 20
  const recorded = await readRecordedDevice(own[0].gitDir, hashBytes)
  if (recorded === 'unreadable') {
    return false
  }
  if (recorded !== 'unrecorded') {
    if (recorded === Number(BigInt.asUintN(32, nearest.device))) {
      return true
    }
    for (const sibling of records.filter((record) => !isOwn(record))) {
      if (
        (await isCheckoutBeside(worktree.path, nearest, sibling, adminOptions)) &&
        (await readRecordedDevice(sibling.gitDir, hashBytes)) === recorded
      ) {
        return true
      }
    }
  }
  // Git for Windows records no device.
  return (
    process.platform === 'win32' &&
    (await localWorktreeDirectoryEmptiness(nearest.path)) === 'nonempty'
  )
}

/** Follows a dangling link to where it points: that drive is the one that may be away. */
async function nearestExistingFolder(start: string): Promise<Folder | null> {
  let path = start
  for (let links = 0; links <= MAX_LINKS;) {
    try {
      const info = await stat(path, { bigint: true })
      return info.isDirectory() ? { path: await realpath(path), device: info.dev } : null
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
    const target = await readlink(path).catch(() => null)
    if (target !== null) {
      links += 1
      path = resolve(dirname(path), target)
      continue
    }
    if (dirname(path) === path) {
      return null
    }
    path = dirname(path)
  }
  return null
}

/** The one drive Git saw this worktree's files on, if its index names exactly one and is up to date. */
async function readRecordedDevice(
  gitDir: string,
  hashBytes: 20 | 32
): Promise<number | 'unreadable' | 'unrecorded'> {
  const index = await readFile(join(gitDir, 'index')).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!index) {
    return 'unrecorded'
  }
  const devices = readGitIndexDevices(index, hashBytes)
  if (!devices) {
    return 'unreadable'
  }
  const [device, ...others] = devices
  if (device === undefined || others.length > 0) {
    return 'unrecorded'
  }
  // After a move to another drive, `git worktree repair` rewrites only `gitdir`.
  const backlink = await stat(join(gitDir, 'gitdir'), { bigint: true })
  return (await wasIndexWrittenSince(backlink.mtimeNs, gitDir)) ? device : 'unrecorded'
}

async function wasIndexWrittenSince(time: bigint, gitDir: string): Promise<boolean> {
  return (await stat(join(gitDir, 'index'), { bigint: true })).mtimeNs >= time
}

/**
 * Another worktree of this repo in the same folder. Alone it proves nothing: it may have been
 * created in the empty mount point. Recording the same former device, it shows a new device number.
 */
async function isCheckoutBeside(
  worktreePath: string,
  parent: Folder,
  { worktreePath: path, gitDir }: WorktreeAdminDirectory,
  options: AdminOptions
): Promise<boolean> {
  if (!path || hostPathKey(dirname(path)) !== hostPathKey(dirname(worktreePath))) {
    return false
  }
  try {
    const folder = await lstat(path, { bigint: true })
    if (!folder.isDirectory() || folder.dev !== parent.device) {
      return false
    }
    const gitFile = join(path, '.git')
    const marker = parseGitdirMarkerPayload((await readCheckoutMetadata(gitFile)).toString('utf8'))
    const target = marker && resolveGitMetadataPath(path, marker, options)
    return (
      !!target &&
      (await realpath(target)) === (await realpath(gitDir)) &&
      // A copy taken off the drive still has the index from there.
      (await wasIndexWrittenSince((await lstat(gitFile, { bigint: true })).ctimeNs, gitDir))
    )
  } catch {
    return false
  }
}

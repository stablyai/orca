import { constants as fsConstants } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { hasErrorCode } from '#shared/errors/errno-code'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { gitStreamStdout } from '../../../git/command-runner/git-stream-stdout'
import { wslMappedDriveDistroForPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { checkpointWslDistro, runCheckpointGit } from './git-checkpoint-env'
export {
  isSafeWslHostPosixPath,
  resolveContainedHostTarget,
  snapshotDirectoryTree,
  snapshotPolicyFilesForPath
} from './git-checkpoint-path-containment'

const CHUNK_BYTES = 64 * 1024

/**
 * Windows' answer to `lstat` of a Linux symlink, which it can neither read nor follow. Outside a
 * distro it may be the answer for an ordinary file, which must not be taken for a link.
 */
export function isUnreadableLinkError(error: unknown, hostPath: string): boolean {
  return (
    hasErrorCode(error, 'EISDIR') &&
    (isWslUncPath(hostPath) || wslMappedDriveDistroForPath(hostPath) !== null)
  )
}

/** Stands for any such link, whose target is not known. */
export const UNREADABLE_LINK_FINGERPRINT = 'unreadable-link'

/** Lossless bigint stat tuple (`dev:ino:mode:size:mtimeNs:ctimeNs`) for file-identity checks. Throws when it can't look. */
export async function pathStatFingerprint(hostPath: string): Promise<string> {
  try {
    const info = await lstat(hostPath, { bigint: true })
    return `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  } catch (error) {
    if (isUnreadableLinkError(error, hostPath)) {
      return UNREADABLE_LINK_FINGERPRINT
    }
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return 'absent'
  }
}

type HostLocation = { hostBaseDir: string; hostPath: string; wslDistro?: string | null }

/** The topmost linked folder above the path, inside the workspace. */
export async function findLinkedParent(entry: HostLocation): Promise<string | null> {
  const folders: string[] = []
  let folder = path.dirname(entry.hostPath)
  while (folder !== entry.hostBaseDir && folder !== path.dirname(folder)) {
    folders.push(folder)
    folder = path.dirname(folder)
  }
  // From the top, since Windows cannot look behind a distro's link.
  for (const parent of folders.toReversed()) {
    try {
      if ((await lstat(parent)).isSymbolicLink()) {
        return parent
      }
    } catch (error) {
      if (isUnreadableLinkError(error, parent)) {
        return parent
      }
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      return null
    }
  }
  return null
}

/** Where a folder really is, also if it or folders above it are gone. */
async function realFolder(folder: string): Promise<string> {
  try {
    return await realpath(folder)
  } catch (error) {
    const parent = path.dirname(folder)
    if (!isDefinitiveAbsence(error) || parent === folder) {
      throw error
    }
    return path.join(await realFolder(parent), path.basename(folder))
  }
}

/** Tells the links above the path from any other ones, also at the same place. */
export async function linkedParentIdentity(entry: HostLocation): Promise<string | null> {
  const linked = await findLinkedParent(entry)
  return linked === null
    ? null
    : [
        linked,
        await pathStatFingerprint(linked),
        await realFolder(path.dirname(entry.hostPath))
      ].join('\0')
}

/**
 * Like `pathStatFingerprint`, but as Git sees the path: nothing exists beyond a linked folder.
 * Git for Windows can write through a junction, so there the file behind the link counts.
 */
export async function gitPathFingerprint(entry: HostLocation): Promise<string> {
  const nativeWindows = process.platform === 'win32' && !entry.wslDistro
  return !nativeWindows && (await findLinkedParent(entry))
    ? 'absent'
    : pathStatFingerprint(entry.hostPath)
}

/** Verify `targetPath`'s parent directory resolves inside `rootDir` (rejecting symlink escapes). */
export async function assertParentContainedInRoot(
  rootDir: string,
  targetPath: string
): Promise<void> {
  const realRoot = await realpath(rootDir)
  let current = path.dirname(targetPath)
  for (let depth = 0; depth < 64; depth++) {
    try {
      const realParent = await realpath(current)
      const rel = path.relative(realRoot, realParent)
      if (
        rel === '' ||
        (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))
      ) {
        return
      }
      throw new Error(`Path escapes workspace root: ${targetPath}`)
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        const next = path.dirname(current)
        if (next === current) {
          throw new Error(`Parent directory outside workspace root: ${targetPath}`)
        }
        current = next
        continue
      }
      throw error
    }
  }
  throw new Error(`Parent directory depth exceeded for ${targetPath}`)
}

/** Copy a regular file using O_NOFOLLOW so a late symlink substitution cannot read outside the workspace. */
export async function copyFileNoFollow(sourcePath: string, destPath: string): Promise<void> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const src = await open(sourcePath, flags)
  try {
    const info = await src.stat({ bigint: true })
    if (!info.isFile()) {
      throw new Error(`Expected regular file during backup: ${sourcePath}`)
    }
    const dst = await open(
      destPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC,
      0o600
    )
    try {
      const buf = Buffer.allocUnsafe(CHUNK_BYTES)
      for (;;) {
        const { bytesRead } = await src.read(buf, 0, CHUNK_BYTES, null)
        if (bytesRead === 0) {
          break
        }
        await dst.write(buf, 0, bytesRead)
      }
    } finally {
      await dst.close()
    }
  } finally {
    await src.close()
  }
}

/** Compare two regular files in bounded 64 KiB chunks (opening `livePath` with O_NOFOLLOW). */
export async function filesHaveSameBytes(livePath: string, backupPath: string): Promise<boolean> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let live: Awaited<ReturnType<typeof open>> | null = null
  let backup: Awaited<ReturnType<typeof open>> | null = null
  try {
    live = await open(livePath, flags)
    backup = await open(backupPath, fsConstants.O_RDONLY)
    const [liveStat, backupStat] = await Promise.all([
      live.stat({ bigint: true }),
      backup.stat({ bigint: true })
    ])
    if (!liveStat.isFile() || !backupStat.isFile() || liveStat.size !== backupStat.size) {
      return false
    }
    const bufA = Buffer.allocUnsafe(CHUNK_BYTES)
    const bufB = Buffer.allocUnsafe(CHUNK_BYTES)
    for (;;) {
      const [readA, readB] = await Promise.all([
        live.read(bufA, 0, CHUNK_BYTES, null),
        backup.read(bufB, 0, CHUNK_BYTES, null)
      ])
      if (readA.bytesRead !== readB.bytesRead) {
        return false
      }
      if (readA.bytesRead === 0) {
        return true
      }
      if (!bufA.subarray(0, readA.bytesRead).equals(bufB.subarray(0, readB.bytesRead))) {
        return false
      }
    }
  } catch {
    return false
  } finally {
    await Promise.all([live?.close().catch(() => {}), backup?.close().catch(() => {})])
  }
}

/** Stream-hash a regular file on disk in 64 KiB chunks using O_NOFOLLOW (never allocates full file in heap). */
async function streamFileSha256(hostPath: string): Promise<string | null> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(hostPath, flags)
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) {
      return null
    }
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(CHUNK_BYTES)
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, CHUNK_BYTES, null)
      if (bytesRead === 0) {
        break
      }
      hash.update(buf.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

export function hashLinkTargetAsGitBlob(target: string, oidLength: number): string {
  const bytes = Buffer.from(target, 'utf8')
  const algorithm = oidLength === 64 ? 'sha256' : 'sha1'
  return createHash(algorithm).update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex')
}

/** Hash a disk file off Electron main using raw `--no-filters` Git hashing, or hash a small symlink target directly. */
export async function hashDiskAsGitBlob(
  input: { baseDir: string; relPath: string; hostPath: string; wslDistro?: string | null },
  oidLength: number
): Promise<string | null> {
  try {
    const info = await lstat(input.hostPath)
    if (info.isSymbolicLink()) {
      return hashLinkTargetAsGitBlob(await readlink(input.hostPath), oidLength)
    }
    if (!info.isFile()) {
      return null
    }
    const hashed = await runCheckpointGit(
      { cwd: input.baseDir, wslDistro: input.wslDistro },
      ['hash-object', '--no-filters', '--', input.relPath],
      { allowNonZeroExit: true }
    )
    const oid = hashed.exitCode === 0 ? hashed.stdout.trim() : ''
    return /^[0-9a-f]{40,64}$/.test(oid) ? oid : null
  } catch {
    return null
  }
}

/**
 * Failure-path fallback for `.gitattributes` (`eol=crlf`, `text=auto`, smudge): compare disk bytes
 * against the exact checkout bytes `git cat-file --filters <commitOid>:<relPath>` produces.
 */
export async function matchesExpectedCheckoutBytes(input: {
  baseDir: string
  relPath: string
  hostPath: string
  commitOid: string
  wslDistro?: string | null
}): Promise<boolean> {
  try {
    const diskHash = await streamFileSha256(input.hostPath)
    if (!diskHash) {
      return false
    }
    const wslDistro = checkpointWslDistro(input.baseDir, input.wslDistro)
    const expectedHash = createHash('sha256')
    await gitStreamStdout(
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.safecrlf=false',
        'cat-file',
        '--filters',
        `${input.commitOid}:${input.relPath}`
      ],
      {
        cwd: input.baseDir,
        ...(wslDistro ? { wslDistro } : {}),
        admissionTier: 'interactive',
        onStdout: (chunk) => {
          expectedHash.update(chunk)
          return undefined
        }
      }
    )
    return diskHash === expectedHash.digest('hex')
  } catch {
    return false
  }
}

export async function isEmptyDirectoryTree(hostPath: string): Promise<boolean> {
  try {
    const info = await lstat(hostPath)
    if (!info.isDirectory()) {
      return false
    }
    const entries = await readdir(hostPath)
    for (const entry of entries) {
      if (!(await isEmptyDirectoryTree(path.join(hostPath, entry)))) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

export type RollbackCandidateEntry = {
  kind: 'absent' | 'file' | 'moved' | 'symlink'
  baseDir: string
  hostBaseDir: string
  relPath: string
  hostPath: string
  wslDistro?: string | null
  commitOid?: string
  expectedBlobOid?: string
  blockingAncestor?: boolean
  preFingerprint?: string
  backupPath?: string
  linkedParent?: string | null
  target?: string | null
}

/** Verify whether a backed-up path can be safely overwritten during rollback without clobbering concurrent edits. */
export async function canSafelyOverwriteForRollback(
  entry: RollbackCandidateEntry,
  /** Where the Linux link at the path leads, if there is one and the distro could tell. */
  distroTarget?: string
): Promise<'overwrite' | 'missing' | 'already-original' | 'conflict'> {
  const currentFingerprint =
    entry.kind === 'absent'
      ? await gitPathFingerprint(entry)
      : await pathStatFingerprint(entry.hostPath)
  if (entry.kind !== 'absent' && currentFingerprint === 'absent') {
    // Behind a new link, the file would land in another folder.
    return (await linkedParentIdentity(entry)) === (entry.linkedParent ?? null)
      ? 'missing'
      : 'conflict'
  }
  if (currentFingerprint === UNREADABLE_LINK_FINGERPRINT && distroTarget !== undefined) {
    if (entry.kind === 'symlink' && entry.target === distroTarget) {
      return 'already-original'
    }
    const { expectedBlobOid: oid } = entry
    return oid && hashLinkTargetAsGitBlob(distroTarget, oid.length) === oid
      ? 'overwrite'
      : 'conflict'
  }
  if ((entry.kind === 'file' || entry.kind === 'symlink') && entry.blockingAncestor) {
    if (currentFingerprint === entry.preFingerprint) {
      return 'already-original'
    }
    return (await isEmptyDirectoryTree(entry.hostPath)) ? 'overwrite' : 'conflict'
  }
  if (entry.kind === 'symlink' && currentFingerprint === UNREADABLE_LINK_FINGERPRINT) {
    // Git may have changed where it leads.
    return 'conflict'
  }
  if (
    (entry.kind === 'file' || entry.kind === 'symlink') &&
    currentFingerprint === entry.preFingerprint &&
    (entry.kind !== 'file' ||
      (entry.backupPath !== undefined &&
        (await filesHaveSameBytes(entry.hostPath, entry.backupPath))))
  ) {
    return 'already-original'
  }
  if (entry.kind === 'absent' && currentFingerprint === 'absent') {
    return 'already-original'
  }
  if (!entry.expectedBlobOid) {
    return 'conflict'
  }
  const diskOid = await hashDiskAsGitBlob(entry, entry.expectedBlobOid.length)
  if (diskOid === entry.expectedBlobOid) {
    return 'overwrite'
  }
  return entry.commitOid &&
    (await matchesExpectedCheckoutBytes({ ...entry, commitOid: entry.commitOid }))
    ? 'overwrite'
    : 'conflict'
}

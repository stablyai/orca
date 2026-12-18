import { constants as fsConstants } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import { checkpointWslDistro } from './git-checkpoint-env'
export {
  isSafeWslHostPosixPath,
  resolveContainedHostTarget,
  snapshotDirectoryTree,
  snapshotPolicyFilesForPath
} from './git-checkpoint-path-containment'

const CHUNK_BYTES = 64 * 1024

/** Lossless bigint stat tuple (`dev:ino:mode:size:mtimeNs:ctimeNs`) for file-identity checks. */
export async function pathStatFingerprint(hostPath: string): Promise<string> {
  try {
    const info = await lstat(hostPath, { bigint: true })
    return `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  } catch {
    return 'absent'
  }
}

/** Verify `targetPath`'s parent directory resolves inside `rootDir` (rejecting symlink escapes). */
export async function assertParentContainedInRoot(
  rootDir: string,
  targetPath: string,
  mode?: 'rollback'
): Promise<void> {
  const realRoot = await realpath(rootDir)
  let current = path.dirname(targetPath)
  for (let depth = 0; depth < 64; depth++) {
    try {
      const realParent = await realpath(current)
      const rel = path.relative(realRoot, realParent)
      if (mode === 'rollback' && rel !== path.relative(rootDir, current)) {
        throw new Error(`Rollback parent was redirected: ${targetPath}`)
      }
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

/** Never truncate a late arrival. Recheck the destination once open and use that handle throughout. */
export async function copyFileNoFollow(
  sourcePath: string,
  destPath: string,
  rollback?: { mode: number; verifyTarget: () => Promise<void> }
): Promise<void> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const src = await open(sourcePath, flags)
  try {
    const info = await src.stat({ bigint: true })
    if (!info.isFile()) {
      throw new Error(`Expected regular file during backup: ${sourcePath}`)
    }
    const dst = await open(destPath, 'wx', 0o600)
    try {
      await rollback?.verifyTarget()
      const buf = Buffer.allocUnsafe(CHUNK_BYTES)
      for (;;) {
        const { bytesRead } = await src.read(buf, 0, CHUNK_BYTES, null)
        if (bytesRead === 0) {
          break
        }
        await dst.writeFile(buf.subarray(0, bytesRead))
      }
      if (rollback) {
        await dst.chmod(rollback.mode)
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
async function streamFileHash(hostPath: string, blobOidLength?: number): Promise<string | null> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(hostPath, flags)
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) {
      return null
    }
    const hash = createHash(blobOidLength === 40 ? 'sha1' : 'sha256')
    if (blobOidLength) {
      hash.update(`blob ${info.size}\0`)
    }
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

/** A broken checkout can prevent even `git hash-object --no-filters` during rollback. */
async function hashDiskAsGitBlob(hostPath: string, oidLength: number): Promise<string | null> {
  try {
    const info = await lstat(hostPath)
    if (info.isSymbolicLink()) {
      const bytes = Buffer.from(await readlink(hostPath), 'utf8')
      const algorithm = oidLength === 64 ? 'sha256' : 'sha1'
      return createHash(algorithm).update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex')
    }
    return info.isFile() ? await streamFileHash(hostPath, oidLength) : null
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
    const diskHash = await streamFileHash(input.hostPath)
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
  relPath: string
  hostPath: string
  wslDistro?: string | null
  commitOid?: string
  expectedBlobOid?: string
  blockingAncestor?: boolean
  preFingerprint?: string
  backupPath?: string
}

/** Verify whether a backed-up path can be safely overwritten during rollback without clobbering concurrent edits. */
export async function canSafelyOverwriteForRollback(
  entry: RollbackCandidateEntry
): Promise<'overwrite' | 'already-original' | 'conflict'> {
  const currentFingerprint = await pathStatFingerprint(entry.hostPath)
  if (entry.kind === 'moved' && !entry.expectedBlobOid) {
    return currentFingerprint === 'absent' ? 'overwrite' : 'conflict'
  }
  if ((entry.kind === 'file' || entry.kind === 'symlink') && entry.blockingAncestor) {
    if (currentFingerprint === entry.preFingerprint) {
      return 'already-original'
    }
    return (await isEmptyDirectoryTree(entry.hostPath)) ? 'overwrite' : 'conflict'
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
  if (entry.kind === 'moved' && currentFingerprint === 'absent') {
    return 'overwrite'
  }
  if (!entry.expectedBlobOid) {
    return 'conflict'
  }
  const diskOid = await hashDiskAsGitBlob(entry.hostPath, entry.expectedBlobOid.length)
  if (diskOid === entry.expectedBlobOid) {
    return 'overwrite'
  }
  return entry.commitOid &&
    (await matchesExpectedCheckoutBytes({ ...entry, commitOid: entry.commitOid }))
    ? 'overwrite'
    : 'conflict'
}

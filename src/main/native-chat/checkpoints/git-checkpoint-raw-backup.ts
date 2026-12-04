import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readlink, rename, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { checkpointWslDistro } from './git-checkpoint-env'
import {
  hashDiskAsGitBlob,
  isEmptyDirectoryTree,
  pathStatFingerprint
} from './git-checkpoint-restore-inspect'

type EntryLocation = {
  baseDir: string
  relPath: string
  hostPath: string
  wslDistro?: string | null
}

type BackupEntry =
  | (EntryLocation & { kind: 'absent'; expectedBlobOid?: string })
  | (EntryLocation & {
      kind: 'file'
      backupPath: string
      preFingerprint: string
      expectedBlobOid?: string
      blockingAncestor?: boolean
    })
  | (EntryLocation & { kind: 'moved'; backupPath: string; expectedBlobOid?: string })
  | (EntryLocation & {
      kind: 'symlink'
      target: string
      preFingerprint: string
      expectedBlobOid?: string
      blockingAncestor?: boolean
    })

function toHostFsPath(filePath: string, wslDistro: string | undefined): string {
  return wslDistro && process.platform === 'win32'
    ? toWindowsWslUncPath(filePath, wslDistro)
    : filePath
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/**
 * Byte-for-byte working-tree backup taken right before files are overwritten or cleaned.
 * Bypasses Git's clean/smudge/.gitattributes/autocrlf pipelines and proves byte ownership on rollback.
 */
export class RawWorkspaceBackup {
  private readonly entries = new Map<string, BackupEntry>()
  private readonly verified = new Set<string>()
  private counter = 0

  private constructor(readonly backupDir: string) {}

  static async create(parentDir: string, operationId: string): Promise<RawWorkspaceBackup> {
    const safeOp = operationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)
    const dir = path.join(parentDir, `orca-rewind-backup-${safeOp}-${randomUUID().slice(0, 8)}`)
    await mkdir(dir, { recursive: true })
    return new RawWorkspaceBackup(dir)
  }

  private resolveHostTarget(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null
  ): string | null {
    const cleanRel = relPath.replace(/\/+$/, '')
    if (!cleanRel || cleanRel === '.') {
      return null
    }
    const parsedWsl = parseWslUncPath(baseDir)
    if (parsedWsl) {
      return toHostFsPath(path.posix.join(parsedWsl.linuxPath, cleanRel), parsedWsl.distro)
    }
    const distro = checkpointWslDistro(baseDir, wslDistro)
    if (distro && baseDir.startsWith('/')) {
      return toHostFsPath(path.posix.join(baseDir, cleanRel), distro)
    }
    return path.resolve(baseDir, cleanRel)
  }

  /** Record a file/symlink/directory (or blocking non-directory/symlink ancestor) before `git restore` overwrites it. */
  async capturePath(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null,
    expectedBlobOid?: string,
    blockingAncestor = false
  ): Promise<void> {
    const hostPath = this.resolveHostTarget(baseDir, relPath, wslDistro)
    if (!hostPath || this.entries.has(hostPath)) {
      return
    }
    const loc: EntryLocation = { baseDir, relPath, hostPath, wslDistro }
    // Detect any file or symlink ancestor first so we never follow a symlinked directory outside the workspace.
    if (!blockingAncestor && (await this.captureBlockingAncestor(baseDir, relPath, wslDistro))) {
      this.entries.set(hostPath, {
        ...loc,
        kind: 'absent',
        ...(expectedBlobOid ? { expectedBlobOid } : {})
      })
      return
    }
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(hostPath)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'ENOTDIR' || code === 'ENOENT') {
        await this.captureBlockingAncestor(baseDir, relPath, wslDistro)
      }
      this.entries.set(hostPath, {
        ...loc,
        kind: 'absent',
        ...(expectedBlobOid ? { expectedBlobOid } : {})
      })
      return
    }
    const preFingerprint = `${info.mode}:${info.size}:${info.mtimeMs}:${info.ino}`
    if (info.isSymbolicLink()) {
      const target = await readlink(hostPath)
      this.entries.set(hostPath, {
        ...loc,
        kind: 'symlink',
        target,
        preFingerprint,
        ...(expectedBlobOid ? { expectedBlobOid } : {}),
        ...(blockingAncestor ? { blockingAncestor: true } : {})
      })
      return
    }
    if (info.isDirectory()) {
      const moved = await this.moveOutPath(baseDir, relPath, wslDistro, expectedBlobOid)
      if (moved !== 'moved') {
        throw new Error(`Could not move directory before restore: ${relPath}`)
      }
      return
    }
    if (info.isFile()) {
      const backupPath = path.join(this.backupDir, `blob-${++this.counter}`)
      await copyFile(hostPath, backupPath)
      this.entries.set(hostPath, {
        ...loc,
        kind: 'file',
        backupPath,
        preFingerprint,
        ...(expectedBlobOid ? { expectedBlobOid } : {}),
        ...(blockingAncestor ? { blockingAncestor: true } : {})
      })
      return
    }
    throw new Error(`Unsupported filesystem entry during restore backup: ${relPath}`)
  }

  /** Walk ancestors top-down; back up the first non-directory (file or symlink) blocking `relPath`. */
  private async captureBlockingAncestor(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null
  ): Promise<boolean> {
    const segments = relPath.replace(/\/+$/, '').split('/')
    let current = ''
    for (let i = 0; i + 1 < segments.length; i++) {
      current = current ? `${current}/${segments[i]}` : segments[i]!
      const ancestorHost = this.resolveHostTarget(baseDir, current, wslDistro)
      if (!ancestorHost) {
        continue
      }
      try {
        const info = await lstat(ancestorHost)
        if (!info.isDirectory()) {
          await this.capturePath(baseDir, current, wslDistro, undefined, true)
          return true
        }
      } catch {
        return false
      }
    }
    return false
  }

  /** Atomically move an untracked clean candidate or replaced directory out of the workspace; fails closed on EXDEV. */
  async moveOutPath(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null,
    expectedBlobOid?: string
  ): Promise<'moved' | 'missing' | 'invalid'> {
    const hostPath = this.resolveHostTarget(baseDir, relPath, wslDistro)
    if (!hostPath) {
      return 'invalid'
    }
    try {
      await lstat(hostPath)
    } catch {
      return 'missing'
    }
    const backupPath = path.join(this.backupDir, `clean-${++this.counter}`)
    await rename(hostPath, backupPath)
    if (!this.entries.has(hostPath)) {
      this.entries.set(hostPath, {
        baseDir,
        relPath,
        hostPath,
        wslDistro,
        kind: 'moved',
        backupPath,
        ...(expectedBlobOid ? { expectedBlobOid } : {})
      })
    }
    return 'moved'
  }

  /** Abort before `git restore` mutates disk if any newly backed-up path in this batch changed concurrently. */
  async verifyPreRestoreUnchanged(): Promise<void> {
    for (const [hostPath, entry] of this.entries) {
      if (this.verified.has(hostPath)) {
        continue
      }
      this.verified.add(hostPath)
      if (entry.kind === 'moved') {
        continue
      }
      const current = await pathStatFingerprint(entry.hostPath)
      const expected = entry.kind === 'absent' ? 'absent' : entry.preFingerprint
      if (current !== expected) {
        throw new Error(`Workspace file changed concurrently before restore: ${entry.hostPath}`)
      }
    }
  }

  private async canSafelyOverwriteForRollback(
    entry: BackupEntry
  ): Promise<'overwrite' | 'already-original' | 'conflict'> {
    const currentFingerprint = await pathStatFingerprint(entry.hostPath)
    if (entry.kind === 'moved' && !entry.expectedBlobOid) {
      return currentFingerprint === 'absent' ? 'overwrite' : 'conflict'
    }
    if ('blockingAncestor' in entry && entry.blockingAncestor) {
      if (currentFingerprint === entry.preFingerprint) {
        return 'already-original'
      }
      return (await isEmptyDirectoryTree(entry.hostPath)) ? 'overwrite' : 'conflict'
    }
    // Check original fingerprint FIRST so unchanged files are never hashed or read during rollback.
    if (
      (entry.kind === 'file' || entry.kind === 'symlink') &&
      currentFingerprint === entry.preFingerprint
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
    const diskOid = await hashDiskAsGitBlob(entry, entry.expectedBlobOid.length)
    return diskOid === entry.expectedBlobOid ? 'overwrite' : 'conflict'
  }

  /** Best-effort per-entry rollback (LIFO); only overwrites bytes proven to belong to this restore. */
  async rollback(): Promise<{ failed: number; errors: unknown[] }> {
    const errors: unknown[] = []
    for (const entry of [...this.entries.values()].toReversed()) {
      try {
        const verdict = await this.canSafelyOverwriteForRollback(entry)
        if (verdict === 'already-original') {
          continue
        }
        if (verdict === 'conflict') {
          errors.push(
            new Error(`Skipped rollback for unproven/concurrently modified path: ${entry.hostPath}`)
          )
          continue
        }
        if (entry.kind === 'absent') {
          await rm(entry.hostPath, { recursive: true, force: true })
          continue
        }
        await mkdir(path.dirname(entry.hostPath), { recursive: true })
        await rm(entry.hostPath, { recursive: true, force: true })
        if (entry.kind === 'moved') {
          await rename(entry.backupPath, entry.hostPath)
        } else if (entry.kind === 'symlink') {
          await symlink(entry.target, entry.hostPath)
        } else {
          await copyFile(entry.backupPath, entry.hostPath)
        }
      } catch (error) {
        errors.push(error)
      }
    }
    return { failed: errors.length, errors }
  }

  async cleanup(): Promise<void> {
    await rm(this.backupDir, { recursive: true, force: true }).catch(() => {})
  }
}

import { isUtf8 } from 'node:buffer'
import { mkdir, readlink, rename, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { statIfPresent } from './git-checkpoint-attributes-guard'
import {
  createBackupDirectory,
  createRollbackLinkCheck,
  exclusiveCheckpointMove,
  restoreBackupFile,
  restoreMovedPath,
  type BackupDirectoryCheck
} from './git-checkpoint-directory'
import {
  assertParentContainedInRoot,
  canSafelyOverwriteForRollback,
  copyFileNoFollow,
  filesHaveSameBytes,
  pathStatFingerprint,
  resolveContainedHostTarget,
  snapshotDirectoryTree,
  snapshotPolicyFilesForPath,
  statFingerprint,
  type RollbackCandidateEntry
} from './git-checkpoint-file-identity'

export type ApprovedDirectorySnapshot = {
  rootIdentity: string
  treeSnapshot: string
  policySnapshot: string
  gitInfoExcludePath?: string | null
  extraPolicyFiles?: readonly string[]
}

type EntryLocation = Omit<RollbackCandidateEntry, 'kind' | 'preFingerprint' | 'backupPath'> & {
  hostBaseDir: string
}

type BackupEntry =
  | (EntryLocation & { kind: 'absent' })
  | (EntryLocation & { kind: 'file'; backupPath: string; mode: number; preFingerprint: string })
  | (EntryLocation & { kind: 'moved'; backupPath: string })
  | (EntryLocation & { kind: 'symlink'; target: string | Buffer; preFingerprint: string })

/**
 * Byte-for-byte working-tree backup taken right before files are overwritten or cleaned.
 * Enforces workspace containment, lossless bigint identity, and byte-exact rollback provenance.
 */
export class RawWorkspaceBackup {
  private readonly entries = new Map<string, BackupEntry>()
  private readonly verified = new Set<string>()
  private counter = 0
  private readonly verifyLinks = createRollbackLinkCheck()

  private constructor(
    private readonly directory: Awaited<ReturnType<typeof createBackupDirectory>>,
    private readonly verifyDirectory?: BackupDirectoryCheck
  ) {}

  static async create(
    parentDir: string,
    operationId: string,
    verifyDirectory?: BackupDirectoryCheck
  ): Promise<RawWorkspaceBackup> {
    const directory = await createBackupDirectory(parentDir, operationId)
    return new RawWorkspaceBackup(directory, verifyDirectory)
  }

  get backupDir(): string {
    return this.directory.dir
  }

  private async verifyTarget(
    target: Pick<EntryLocation, 'hostBaseDir' | 'hostPath'>,
    phase: 'move' | 'rollback' = 'rollback'
  ) {
    await this.verifyDirectory?.(phase, target.hostBaseDir)
    await this.directory.verify()
    await assertParentContainedInRoot(target.hostBaseDir, target.hostPath, 'rollback')
  }

  /** Record a file/symlink/directory (or blocking ancestor) before `git restore` overwrites it. */
  async capturePath(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null,
    expectedBlobOid?: string,
    commitOid?: string,
    blockingAncestor = false,
    approvedDirectories?: ReadonlyMap<string, ApprovedDirectorySnapshot>
  ): Promise<void> {
    const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
    if (!resolved) {
      throw new Error(`Unsafe or out-of-workspace path during restore backup: ${relPath}`)
    }
    if (this.entries.has(resolved.hostPath)) {
      return
    }
    const { hostPath } = resolved
    const loc = {
      ...resolved,
      baseDir,
      relPath,
      wslDistro,
      commitOid,
      expectedBlobOid,
      blockingAncestor
    }
    if (!blockingAncestor && (await this.captureBlockingAncestor(baseDir, relPath, wslDistro))) {
      this.entries.set(hostPath, { ...loc, kind: 'absent' })
      return
    }
    const info = await statIfPresent(hostPath)
    if (!info) {
      await this.captureBlockingAncestor(baseDir, relPath, wslDistro)
      this.entries.set(hostPath, { ...loc, kind: 'absent' })
      return
    }
    const preFingerprint = statFingerprint(info)
    if (info.isSymbolicLink()) {
      const bytes = await readlink(hostPath, { encoding: 'buffer' })
      const target = isUtf8(bytes) ? bytes.toString() : bytes
      this.entries.set(hostPath, { ...loc, kind: 'symlink', target, preFingerprint })
      return
    }
    if (info.isDirectory()) {
      const approved = approvedDirectories?.get(hostPath)
      if (!approved || approved.rootIdentity !== `${info.dev}:${info.ino}`) {
        throw new Error(`Refused to replace unverified directory during restore: ${relPath}`)
      }
      const moved = await this.moveOutPath(
        baseDir,
        relPath,
        wslDistro,
        expectedBlobOid,
        commitOid,
        approved
      )
      if (moved !== 'moved') {
        throw new Error(`Could not move directory before restore: ${relPath}`)
      }
      return
    }
    if (info.isFile()) {
      await this.verifyTarget(resolved, 'move')
      await this.verifyLinks(hostPath, info.dev)
      const backupPath = path.join(this.backupDir, `blob-${++this.counter}`)
      await copyFileNoFollow(hostPath, backupPath)
      const mode = Number(info.mode & 0o7777n)
      this.entries.set(hostPath, { ...loc, kind: 'file', backupPath, mode, preFingerprint })
      return
    }
    throw new Error(`Unsupported filesystem entry during restore backup: ${relPath}`)
  }

  private async captureBlockingAncestor(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null
  ): Promise<boolean> {
    const segments = relPath.replace(/\/+$/, '').split('/')
    let current = ''
    for (let i = 0; i + 1 < segments.length; i++) {
      current = current ? `${current}/${segments[i]}` : segments[i]!
      const ancestor = resolveContainedHostTarget(baseDir, current, wslDistro)
      if (!ancestor) {
        throw new Error(`Unsafe or out-of-workspace ancestor path during restore: ${current}`)
      }
      const info = await statIfPresent(ancestor.hostPath)
      if (!info) {
        return false
      }
      if (!info.isDirectory()) {
        await this.capturePath(baseDir, current, wslDistro, undefined, undefined, true)
        return true
      }
      if (this.verifyDirectory && (await statIfPresent(path.join(ancestor.hostPath, '.git')))) {
        throw new Error(`Refused to rewind through a nested checkout: ${current}`)
      }
    }
    return false
  }

  /** Atomically move an untracked clean candidate or replaced directory out of the workspace; fails closed on EXDEV or post-start edit. */
  async moveOutPath(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null,
    expectedBlobOid?: string,
    commitOid?: string,
    approvedDir?: ApprovedDirectorySnapshot
  ): Promise<'moved' | 'missing' | 'invalid'> {
    const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
    if (!resolved) {
      return 'invalid'
    }
    const { hostBaseDir, hostPath } = resolved
    const info = await statIfPresent(hostPath)
    if (!info) {
      return 'missing'
    }
    const backupPath = path.join(this.backupDir, `clean-${++this.counter}`)
    const loc = { ...resolved, baseDir, relPath, wslDistro, commitOid, expectedBlobOid }
    const moved: BackupEntry = { ...loc, kind: 'moved', backupPath }
    if (
      approvedDir &&
      (!info.isDirectory() || `${info.dev}:${info.ino}` !== approvedDir.rootIdentity)
    ) {
      throw new Error(`Refused to move replaced directory during restore: ${relPath}`)
    }
    // Use the filesystem's own clock. NTFS file times can run ahead of Date.now().
    if (!expectedBlobOid && info.isFile() && info.mtimeNs > this.directory.startedAt) {
      throw new Error(`Untracked file was modified after rewind started: ${relPath}`)
    }
    const move =
      info.isDirectory() || process.platform === 'win32' ? await exclusiveCheckpointMove() : rename
    await this.directory.record([moved], 'plan')
    if (info.isFile() && process.platform !== 'win32') {
      await this.verifyTarget(resolved, 'move')
      await this.verifyLinks(hostPath, info.dev)
    }
    await this.verifyTarget(resolved, 'move')
    const current = await statIfPresent(hostPath)
    if (!current) {
      return 'missing'
    }
    if (statFingerprint(current) !== statFingerprint(info)) {
      throw new Error(`Untracked path changed before rewind: ${relPath}`)
    }
    try {
      await move(hostPath, backupPath)
    } catch (error) {
      // A helper can exit after the move but before reporting success.
      const saved = await statIfPresent(backupPath)
      if (!info.isDirectory() || saved?.dev !== info.dev || saved.ino !== info.ino) {
        throw error
      }
    }
    if (!this.entries.has(hostPath)) {
      this.entries.set(hostPath, moved)
    }
    if (approvedDir) {
      const { gitInfoExcludePath, extraPolicyFiles } = approvedDir
      const [movedSnapshot, currentPolicy] = await Promise.all([
        snapshotDirectoryTree(backupPath),
        snapshotPolicyFilesForPath(hostBaseDir, relPath, gitInfoExcludePath, extraPolicyFiles)
      ])
      if (
        currentPolicy !== approvedDir.policySnapshot ||
        !movedSnapshot ||
        movedSnapshot.hasBareGitRepo ||
        movedSnapshot.digest !== approvedDir.treeSnapshot
      ) {
        // Rollback owns the move and will refuse a destination that reappeared.
        throw new Error(`Refused to replace concurrently modified directory: ${relPath}`)
      }
    }
    return 'moved'
  }

  /** Abort before `git restore` mutates disk if any newly backed-up path changed (stat or bytes). */
  async verifyPreRestoreUnchanged(): Promise<void> {
    const batch = [...this.entries.values()].filter(
      (entry) => entry.kind !== 'moved' && !this.verified.has(entry.hostPath)
    )
    await this.directory.record(batch, 'plan')
    for (const entry of batch) {
      this.verified.add(entry.hostPath)
      const current = await pathStatFingerprint(entry.hostPath)
      const expected = 'preFingerprint' in entry ? entry.preFingerprint : 'absent'
      if (current !== expected) {
        throw new Error(`Workspace file changed concurrently before restore: ${entry.hostPath}`)
      }
      if (entry.kind === 'file' && !(await filesHaveSameBytes(entry.hostPath, entry.backupPath))) {
        throw new Error(`Workspace file bytes changed before restore: ${entry.hostPath}`)
      }
    }
  }

  /** Best-effort per-entry rollback (LIFO); enforces workspace containment and byte-exact ownership. */
  async rollback(): Promise<{ failed: number; errors: unknown[] }> {
    const errors: unknown[] = []
    const pending: BackupEntry[] = []
    for (const entry of [...this.entries.values()].toReversed()) {
      try {
        const verdict = await canSafelyOverwriteForRollback(entry)
        if (verdict === 'already-original') {
          continue
        }
        if (verdict === 'conflict') {
          throw new Error(
            `Skipped rollback for unproven/concurrently modified path: ${entry.hostPath}`
          )
        }
        const verifyTarget = () => this.verifyTarget(entry)
        await verifyTarget()
        if (entry.kind === 'absent') {
          await rm(entry.hostPath, { recursive: true, force: true })
          continue
        }
        if (entry.kind === 'file') {
          await restoreBackupFile(entry, verifyTarget)
          continue
        }
        await mkdir(path.dirname(entry.hostPath), { recursive: true })
        await verifyTarget()
        if (verdict === 'overwrite') {
          await rm(entry.hostPath, { recursive: !!entry.blockingAncestor, force: true })
          await verifyTarget()
        }
        await (entry.kind === 'moved'
          ? restoreMovedPath(entry, verifyTarget)
          : symlink(entry.target, entry.hostPath))
      } catch (error) {
        pending.push(entry)
        errors.push(error)
      }
    }
    await this.directory.record(pending, 'pending').catch((error) => errors.push(error))
    return { failed: pending.length, errors }
  }

  async cleanup(): Promise<void> {
    await this.directory.cleanup().catch(() => {})
  }
}

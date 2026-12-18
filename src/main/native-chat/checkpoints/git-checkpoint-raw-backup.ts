import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, mkdir, readlink, rename, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { isAbsentFsError } from './git-checkpoint-attributes-guard'
import { writeRecoveryMap, type BackupDirectoryCheck } from './git-checkpoint-directory'
import {
  assertParentContainedInRoot,
  canSafelyOverwriteForRollback,
  copyFileNoFollow,
  filesHaveSameBytes,
  pathStatFingerprint,
  resolveContainedHostTarget,
  snapshotDirectoryTree,
  snapshotPolicyFilesForPath,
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
  | (EntryLocation & { kind: 'symlink'; target: string; preFingerprint: string })

/**
 * Byte-for-byte working-tree backup taken right before files are overwritten or cleaned.
 * Enforces workspace containment, lossless bigint identity, and byte-exact rollback provenance.
 */
export class RawWorkspaceBackup {
  private readonly entries = new Map<string, BackupEntry>()
  private readonly verified = new Set<string>()
  private counter = 0

  private constructor(
    readonly backupDir: string,
    private readonly initial: BigIntStats,
    private readonly verifyDirectory?: BackupDirectoryCheck
  ) {}

  static async create(
    parentDir: string,
    operationId: string,
    verifyDirectory?: BackupDirectoryCheck
  ): Promise<RawWorkspaceBackup> {
    const safeOp = operationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)
    const dir = path.join(parentDir, `orca-rewind-backup-${safeOp}-${randomUUID().slice(0, 8)}`)
    await mkdir(dir, { recursive: true })
    // Stamp the start with the workspace's own filesystem clock (same device): Windows file times
    // run ~1 ms ahead of Date.now(), which flagged files written just before rewind as edited.
    return new RawWorkspaceBackup(dir, await lstat(dir, { bigint: true }), verifyDirectory)
  }

  private async verifyTarget(
    target: Pick<EntryLocation, 'hostBaseDir' | 'hostPath'>,
    phase: 'move' | 'rollback' = 'rollback'
  ) {
    await this.verifyDirectory?.(phase)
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
    const { hostBaseDir, hostPath } = resolved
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
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(hostPath, { bigint: true })
    } catch (error) {
      if (isAbsentFsError(error)) {
        await this.captureBlockingAncestor(baseDir, relPath, wslDistro)
      }
      this.entries.set(hostPath, { ...loc, kind: 'absent' })
      return
    }
    const preFingerprint = `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    if (info.isSymbolicLink()) {
      const target = await readlink(hostPath)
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
      await assertParentContainedInRoot(hostBaseDir, hostPath)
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
      try {
        const info = await lstat(ancestor.hostPath)
        if (!info.isDirectory()) {
          await this.capturePath(baseDir, current, wslDistro, undefined, undefined, true)
          return true
        }
      } catch {
        return false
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
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(hostPath, { bigint: true })
    } catch {
      return 'missing'
    }
    if (
      approvedDir &&
      (!info.isDirectory() || `${info.dev}:${info.ino}` !== approvedDir.rootIdentity)
    ) {
      throw new Error(`Refused to move replaced directory during restore: ${relPath}`)
    }
    if (!expectedBlobOid && info.isFile() && info.mtimeNs > this.initial.mtimeNs) {
      throw new Error(`Untracked file was modified after rewind started: ${relPath}`)
    }
    await this.verifyTarget(resolved, 'move')
    const backupPath = path.join(this.backupDir, `clean-${++this.counter}`)
    await rename(hostPath, backupPath)
    const recordMoved = () => {
      if (this.entries.has(hostPath)) {
        return
      }
      this.entries.set(hostPath, {
        ...resolved,
        baseDir,
        relPath,
        wslDistro,
        kind: 'moved',
        backupPath,
        ...(commitOid ? { commitOid } : {}),
        ...(expectedBlobOid ? { expectedBlobOid } : {})
      })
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
        const occupied = await lstat(hostPath).then(
          () => true,
          () => false
        )
        await (occupied
          ? Promise.resolve(recordMoved())
          : this.verifyTarget(resolved)
              .then(() => rename(backupPath, hostPath))
              .catch(recordMoved))
        throw new Error(`Refused to replace concurrently modified directory: ${relPath}`)
      }
    }
    recordMoved()
    return 'moved'
  }

  /** Abort before `git restore` mutates disk if any newly backed-up path changed (stat or bytes). */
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
        await this.verifyTarget(entry)
        if (entry.kind === 'absent') {
          await rm(entry.hostPath, { recursive: true, force: true })
          continue
        }
        await mkdir(path.dirname(entry.hostPath), { recursive: true })
        await this.verifyTarget(entry)
        await rm(entry.hostPath, { recursive: true, force: true })
        await this.verifyTarget(entry)
        if (entry.kind === 'moved') {
          await rename(entry.backupPath, entry.hostPath)
        } else if (entry.kind === 'symlink') {
          await symlink(entry.target, entry.hostPath)
        } else {
          await copyFileNoFollow(entry.backupPath, entry.hostPath, {
            mode: entry.mode,
            verifyTarget: () => this.verifyTarget(entry)
          })
        }
      } catch (error) {
        pending.push(entry)
        errors.push(error)
      }
    }
    if (this.verifyDirectory && pending.length) {
      await writeRecoveryMap(this.backupDir, this.initial, pending).catch((error) =>
        errors.push(error)
      )
    }
    return { failed: pending.length, errors }
  }

  async cleanup(): Promise<void> {
    await rm(this.backupDir, { recursive: true, force: true }).catch(() => {})
  }
}

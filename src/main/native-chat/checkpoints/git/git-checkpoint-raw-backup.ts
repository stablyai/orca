import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readlink, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import {
  assertParentContainedInRoot,
  copyFileNoFollow,
  filesHaveSameBytes,
  findLinkedParent,
  linkedParentIdentity,
  isUnreadableLinkError,
  UNREADABLE_LINK_FINGERPRINT,
  gitPathFingerprint,
  pathStatFingerprint,
  resolveContainedHostTarget,
  snapshotDirectoryTree,
  snapshotPolicyFilesForPath
} from './git-checkpoint-file-identity'
import { writeBackupFileList } from './git-checkpoint-backup-file-list'
import {
  DistroLinkTimeoutError,
  readDistroLinks,
  removeDistroFolder,
  removeDistroLinks
} from './git-checkpoint-distro-links'
import { distroPathOf } from './git-checkpoint-path-containment'
import {
  rollbackBackupEntries,
  type BackupEntry,
  type EntryLocation
} from './git-checkpoint-raw-backup-rollback'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

export type ReplacedFile = Extract<BackupEntry, { kind: 'file' }>

export type ApprovedDirectorySnapshot = {
  rootIdentity: string
  treeSnapshot: string
  policySnapshot: string
  gitInfoExcludePath?: string | null
  extraPolicyFiles?: readonly string[]
}

/**
 * Byte-for-byte working-tree backup taken right before files are overwritten or cleaned.
 * Enforces workspace containment, lossless bigint identity, and byte-exact rollback provenance.
 */
export class RawWorkspaceBackup {
  private readonly entries = new Map<string, BackupEntry>()
  private readonly verified = new Set<string>()
  private removalTimeout: DistroLinkTimeoutError | null = null
  private readonly linkedParents = new Map<string, string | null>()
  private counter = 0

  private constructor(
    readonly backupDir: string,
    private readonly startedAtNs: bigint
  ) {}

  static async create(parentDir: string, operationId: string): Promise<RawWorkspaceBackup> {
    const safeOp = operationId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)
    const dir = path.join(parentDir, `orca-rewind-backup-${safeOp}-${randomUUID().slice(0, 8)}`)
    await mkdir(dir, { recursive: true })
    // Stamp the start with the workspace's own filesystem clock (same device): Windows file times
    // run ~1 ms ahead of Date.now(), which flagged files written just before rewind as edited.
    return new RawWorkspaceBackup(dir, (await lstat(dir, { bigint: true })).mtimeNs)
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
    const loc: EntryLocation = {
      baseDir,
      hostBaseDir,
      relPath,
      hostPath,
      wslDistro,
      ...(commitOid ? { commitOid } : {})
    }
    const extra = {
      ...(expectedBlobOid ? { expectedBlobOid } : {}),
      ...(blockingAncestor ? { blockingAncestor: true } : {})
    }
    if (!blockingAncestor && (await this.captureBlockingAncestor(baseDir, relPath, wslDistro))) {
      // Refuse before recording it as absent: rollback deletes what it finds at an absent path.
      if ((await gitPathFingerprint(loc)) !== 'absent') {
        throw new Error(`Refused to restore through a linked folder: ${relPath}`)
      }
      this.entries.set(hostPath, {
        ...loc,
        kind: 'absent',
        ...(expectedBlobOid ? { expectedBlobOid } : {})
      })
      return
    }
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(hostPath, { bigint: true })
    } catch (error) {
      if (isUnreadableLinkError(error, hostPath)) {
        this.entries.set(hostPath, {
          ...loc,
          kind: 'symlink',
          target: null,
          preFingerprint: UNREADABLE_LINK_FINGERPRINT,
          ...extra
        })
        return
      }
      // Rollback deletes what it finds at a path recorded as absent.
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      await this.captureBlockingAncestor(baseDir, relPath, wslDistro)
      this.entries.set(hostPath, {
        ...loc,
        kind: 'absent',
        ...(expectedBlobOid ? { expectedBlobOid } : {})
      })
      return
    }
    const preFingerprint = `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    if (info.isSymbolicLink()) {
      const target = await readlink(hostPath)
      this.entries.set(hostPath, { ...loc, kind: 'symlink', target, preFingerprint, ...extra })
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
      this.entries.set(hostPath, {
        ...loc,
        kind: 'file',
        backupPath,
        mode,
        preFingerprint,
        ...extra
      })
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
      const isDirectory = await lstat(ancestor.hostPath).then(
        (info) => info.isDirectory(),
        (error: unknown) => {
          if (isUnreadableLinkError(error, ancestor.hostPath)) {
            return false
          }
          if (!isDefinitiveAbsence(error)) {
            throw error
          }
          return null
        }
      )
      if (isDirectory === null) {
        return false
      }
      if (!isDirectory) {
        await this.capturePath(baseDir, current, wslDistro, undefined, undefined, true)
        return true
      }
    }
    return false
  }

  /** Atomically move an untracked clean candidate or replaced directory out of the workspace; fails closed on EXDEV and leaves a file edited after the start in place. */
  async moveOutPath(
    baseDir: string,
    relPath: string,
    wslDistro?: string | null,
    expectedBlobOid?: string,
    commitOid?: string,
    approvedDir?: ApprovedDirectorySnapshot
  ): Promise<'moved' | 'missing' | 'invalid' | 'changed' | 'distro-link'> {
    const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
    if (!resolved) {
      return 'invalid'
    }
    const { hostBaseDir, hostPath } = resolved
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(hostPath, { bigint: true })
    } catch (error) {
      if (!approvedDir && isUnreadableLinkError(error, hostPath)) {
        return 'distro-link'
      }
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      return 'missing'
    }
    if (
      approvedDir &&
      (!info.isDirectory() || `${info.dev}:${info.ino}` !== approvedDir.rootIdentity)
    ) {
      throw new Error(`Refused to move replaced directory during restore: ${relPath}`)
    }
    if (!expectedBlobOid && info.isFile() && info.mtimeNs > this.startedAtNs) {
      return 'changed'
    }
    await assertParentContainedInRoot(hostBaseDir, hostPath)
    const folder = path.dirname(hostPath)
    let linkedParent = this.linkedParents.get(folder)
    if (linkedParent === undefined) {
      linkedParent = await linkedParentIdentity({ hostBaseDir, hostPath })
      this.linkedParents.set(folder, linkedParent)
    }
    const backupPath = path.join(this.backupDir, `clean-${++this.counter}`)
    await rename(hostPath, backupPath)
    const recordMoved = () => {
      if (this.entries.has(hostPath)) {
        return
      }
      this.entries.set(hostPath, {
        baseDir,
        hostBaseDir,
        relPath,
        hostPath,
        wslDistro,
        kind: 'moved',
        backupPath,
        linkedParent,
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
          : rename(backupPath, hostPath).catch(recordMoved))
        throw new Error(`Refused to replace concurrently modified directory: ${relPath}`)
      }
    }
    recordMoved()
    return 'moved'
  }

  /** Windows can't move every Linux link away and back, so these are recorded, removed and made again. */
  async removeDistroLinks(
    baseDir: string,
    relPaths: readonly string[],
    wslDistro?: string | null
  ): Promise<void> {
    const located = relPaths.flatMap((relPath) => {
      const resolved = resolveContainedHostTarget(baseDir, relPath, wslDistro)
      return resolved ? [{ baseDir, relPath, wslDistro, ...resolved }] : []
    })
    const links = await readDistroLinks(located.map(({ hostPath }) => hostPath))
    const removals = located.map((loc) => {
      const link = links.get(loc.hostPath)
      if (!link || link.mtimeMs > Number(this.startedAtNs) / 1e6) {
        throw new Error(`Linux link could not be read or is too new: ${loc.relPath}`)
      }
      this.entries.set(loc.hostPath, {
        ...loc,
        kind: 'symlink',
        target: link.target,
        modified: link.modified,
        preFingerprint: UNREADABLE_LINK_FINGERPRINT
      })
      return { hostPath: loc.hostPath, link }
    })
    await this.writeFileList()
    await removeDistroLinks(removals, this.backupDir).catch((error: unknown) => {
      if (error instanceof DistroLinkTimeoutError) {
        this.removalTimeout = error
      }
      throw error
    })
  }

  /** Without a target, the rollback can only report such a link. */
  private async readCapturedLinkTargets(): Promise<void> {
    const unread = [...this.entries].filter(
      ([hostPath, entry]) =>
        entry.kind === 'symlink' && entry.target === null && !this.verified.has(hostPath)
    )
    if (unread.length === 0) {
      return
    }
    const links = await readDistroLinks(unread.map(([hostPath]) => hostPath)).catch(() => null)
    for (const [hostPath, entry] of unread) {
      const link = links?.get(hostPath)
      if (link && entry.kind === 'symlink') {
        this.entries.set(hostPath, { ...entry, target: link.target, modified: link.modified })
      }
    }
    await this.writeFileList()
  }

  /** Abort before `git restore` mutates disk if any newly backed-up path changed (stat or bytes). */
  async verifyPreRestoreUnchanged(): Promise<void> {
    await this.readCapturedLinkTargets()
    for (const [hostPath, entry] of this.entries) {
      if (this.verified.has(hostPath)) {
        continue
      }
      this.verified.add(hostPath)
      if (entry.kind === 'moved') {
        continue
      }
      const linkedParent = entry.kind === 'absent' ? await findLinkedParent(entry) : null
      if (linkedParent) {
        const link = this.entries.get(linkedParent)
        const backedUp = link?.kind === 'symlink' ? link.preFingerprint : null
        // Git replaces the link, so it must be the one that rollback puts back.
        if ((await pathStatFingerprint(linkedParent)) !== backedUp) {
          throw new Error(`Workspace folder changed concurrently before restore: ${linkedParent}`)
        }
      }
      const current =
        entry.kind === 'absent'
          ? await gitPathFingerprint(entry)
          : await pathStatFingerprint(entry.hostPath)
      const expected = entry.kind === 'absent' ? 'absent' : entry.preFingerprint
      if (current !== expected) {
        throw new Error(`Workspace file changed concurrently before restore: ${entry.hostPath}`)
      }
      if (entry.kind === 'file' && !(await filesHaveSameBytes(entry.hostPath, entry.backupPath))) {
        throw new Error(`Workspace file bytes changed before restore: ${entry.hostPath}`)
      }
    }
  }

  async rollback(
    assertFolderHolds?: () => Promise<void>
  ): Promise<{ failed: number; errors: unknown[] }> {
    const { errors } = await rollbackBackupEntries(
      [...this.entries.values()],
      this.backupDir,
      assertFolderHolds
    )
    // It may have outlived its wsl.exe, so the backup stays even if every link looks right by now.
    const all = this.removalTimeout ? [...errors, this.removalTimeout] : errors
    return { failed: all.length, errors: all }
  }

  replacedFiles(): ReplacedFile[] {
    return [...this.entries.values()].filter((entry) => entry.kind === 'file')
  }

  /** Also written before a link is removed: where it led is stored nowhere else. */
  writeFileList(showPath = (hostPath: string) => hostPath): Promise<void> {
    return writeBackupFileList(this.backupDir, [...this.entries.values()], showPath)
  }

  async cleanup(): Promise<void> {
    const { backupDir } = this
    await rm(backupDir, { recursive: true, force: true }).catch(() => {})
    const isLeft = () =>
      lstat(backupDir).then(
        () => true,
        (error: unknown) => !isDefinitiveAbsence(error)
      )
    if (distroPathOf(backupDir) && (await isLeft())) {
      await removeDistroFolder(backupDir).catch(() => {})
    }
  }
}

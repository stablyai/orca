import { constants } from 'node:fs'
import { chmod, copyFile, mkdir, rename, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import {
  assertParentContainedInRoot,
  canSafelyOverwriteForRollback,
  linkedParentIdentity
} from './git-checkpoint-file-identity'

export type EntryLocation = {
  baseDir: string
  hostBaseDir: string
  relPath: string
  hostPath: string
  wslDistro?: string | null
  commitOid?: string
  expectedBlobOid?: string
  blockingAncestor?: boolean
}

export type BackupEntry =
  | (EntryLocation & { kind: 'absent' })
  | (EntryLocation & { kind: 'file'; backupPath: string; mode: number; preFingerprint: string })
  | (EntryLocation & {
      kind: 'moved'
      backupPath: string
      /** The link it was behind already: Git for Windows lists files through a junction. */
      linkedParent: string | null
    })
  | (EntryLocation & {
      kind: 'symlink'
      /** Null for a Linux link that Windows cannot read. */
      target: string | null
      preFingerprint: string
    })

/**
 * Best-effort per-entry rollback (LIFO); enforces workspace containment and byte-exact ownership.
 * `assertFolderHolds` throws once the workspace path may lead elsewhere; nothing is written after that.
 */
export async function rollbackBackupEntries(
  entries: readonly BackupEntry[],
  assertFolderHolds?: () => Promise<void>
): Promise<{ failed: number; errors: unknown[] }> {
  const errors: unknown[] = []
  try {
    for (const entry of entries.toReversed()) {
      await assertFolderHolds?.()
      await rollbackEntry(entry).catch((error: unknown) => errors.push(error))
    }
    // The last write may have gone elsewhere, so the backup is still needed.
    if (entries.length > 0) {
      await assertFolderHolds?.()
    }
  } catch (error) {
    errors.push(error)
  }
  return { failed: errors.length, errors }
}

async function rollbackEntry(entry: BackupEntry): Promise<void> {
  const verdict = await canSafelyOverwriteForRollback(entry)
  if (verdict === 'already-original') {
    return
  }
  if (verdict === 'conflict') {
    throw new Error(`Skipped rollback for unproven/concurrently modified path: ${entry.hostPath}`)
  }
  if (entry.kind === 'symlink' && entry.target === null) {
    throw new Error(`Cannot put back a Linux link: ${entry.hostPath}`)
  }
  await assertParentContainedInRoot(entry.hostBaseDir, entry.hostPath)
  if (entry.kind === 'absent') {
    await rm(entry.hostPath, { recursive: true, force: true })
    return
  }
  await mkdir(path.dirname(entry.hostPath), { recursive: true })
  await assertParentContainedInRoot(entry.hostBaseDir, entry.hostPath)
  const linkedParent = entry.kind === 'moved' ? entry.linkedParent : null
  if (verdict === 'missing' && (await linkedParentIdentity(entry)) !== linkedParent) {
    throw new Error(`Skipped rollback behind a new link: ${entry.hostPath}`)
  }
  // A path that was missing may exist by now: don't delete that.
  if (verdict !== 'missing') {
    await rm(entry.hostPath, { recursive: true, force: true })
  }
  if (entry.kind === 'moved') {
    await rename(entry.backupPath, entry.hostPath)
  } else if (entry.kind === 'symlink') {
    await symlink(entry.target!, entry.hostPath)
  } else {
    await copyFile(
      entry.backupPath,
      entry.hostPath,
      verdict === 'missing' ? constants.COPYFILE_EXCL : 0
    )
    await chmod(entry.hostPath, entry.mode)
  }
}

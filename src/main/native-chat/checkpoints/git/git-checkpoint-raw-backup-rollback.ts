import { constants } from 'node:fs'
import { chmod, copyFile, mkdir, rename, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import {
  createDistroLinks,
  readDistroLinks,
  removeDistroLinks,
  type DistroLinkAt
} from './git-checkpoint-distro-links'
import {
  assertParentContainedInRoot,
  canSafelyOverwriteForRollback,
  linkedParentIdentity,
  pathStatFingerprint,
  UNREADABLE_LINK_FINGERPRINT
} from './git-checkpoint-file-identity'
import { distroPathOf } from './git-checkpoint-path-containment'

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
      /** Null for a Linux link whose target the distro could not tell. */
      target: string | null
      /** Of a Linux link, which only the distro can make again. */
      modified?: string
      preFingerprint: string
    })

/**
 * Best-effort per-entry rollback (LIFO); enforces workspace containment and byte-exact ownership.
 * `assertFolderHolds` throws once the workspace path may lead elsewhere; nothing is written after that.
 */
export async function rollbackBackupEntries(
  entries: readonly BackupEntry[],
  backupDir: string,
  assertFolderHolds?: () => Promise<void>
): Promise<{ failed: number; errors: unknown[] }> {
  const errors: unknown[] = []
  const linksToMake: DistroLinkAt[] = []
  const foldersOfLinks = new Set<string>()
  try {
    const targets = await removeRestoredDistroLinks(entries, backupDir, assertFolderHolds).catch(
      (error: unknown) => {
        errors.push(error)
        return new Map<string, string>()
      }
    )
    for (const entry of entries.toReversed()) {
      await assertFolderHolds?.()
      await rollbackEntry(entry, targets.get(entry.hostPath), linksToMake, foldersOfLinks).catch(
        (error: unknown) => errors.push(error)
      )
    }
    if (linksToMake.length > 0) {
      await assertFolderHolds?.()
      await createDistroLinks(linksToMake).catch((error: unknown) => errors.push(error))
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

/** Takes away the Linux links that Git put in place of something else; returns where the others lead. */
async function removeRestoredDistroLinks(
  entries: readonly BackupEntry[],
  backupDir: string,
  assertFolderHolds?: () => Promise<void>
): Promise<Map<string, string>> {
  const linked: BackupEntry[] = []
  for (const entry of entries) {
    if (
      distroPathOf(entry.hostPath) &&
      (await pathStatFingerprint(entry.hostPath).catch(() => null)) === UNREADABLE_LINK_FINGERPRINT
    ) {
      linked.push(entry)
    }
  }
  const links = await readDistroLinks(linked.map(({ hostPath }) => hostPath))
  const targets = new Map<string, string>()
  const removals: DistroLinkAt[] = []
  for (const entry of linked) {
    const link = links.get(entry.hostPath)
    if (!link) {
      continue
    }
    if ((await canSafelyOverwriteForRollback(entry, link.target)) === 'overwrite') {
      removals.push({ hostPath: entry.hostPath, link })
    } else {
      targets.set(entry.hostPath, link.target)
    }
  }
  if (removals.length > 0) {
    await assertFolderHolds?.()
    await removeDistroLinks(removals, backupDir)
  }
  return targets
}

async function rollbackEntry(
  entry: BackupEntry,
  distroTarget: string | undefined,
  linksToMake: DistroLinkAt[],
  /** Folders checked for an earlier link: over the share, the checks below take most of the time. */
  foldersOfLinks: Set<string>
): Promise<void> {
  const link =
    entry.kind === 'symlink' && entry.target !== null && entry.modified !== undefined
      ? { hostPath: entry.hostPath, link: { target: entry.target, modified: entry.modified } }
      : null
  const folder = path.dirname(entry.hostPath)
  // The distro checks the folder and the path again before it makes the link.
  if (
    link &&
    foldersOfLinks.has(folder) &&
    (await pathStatFingerprint(entry.hostPath)) === 'absent'
  ) {
    linksToMake.push(link)
    return
  }
  const verdict = await canSafelyOverwriteForRollback(entry, distroTarget)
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
  await mkdir(folder, { recursive: true })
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
  } else if (link) {
    linksToMake.push(link)
    foldersOfLinks.add(folder)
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

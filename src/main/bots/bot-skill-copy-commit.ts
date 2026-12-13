// Batched write-ahead commit, staged validation, and atomic directory swaps for bot skill copies.
import { lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
import {
  dropManagedCopyTracking,
  mergeCleanupBackups,
  skillCopyBackupName,
  verifyPristineSkillTree,
  writeManagedSkillCopies,
  type ManagedSkillCopyBackupCleanup,
  type ManagedSkillCopyEntry,
  type ManagedSkillCopyMap
} from './bot-skill-copy-manifest'
import {
  removeStagedDirContained,
  removeVerifiedLink,
  verifyRealAgentSkillsDir,
  type DirIdentity
} from './bot-skill-copy-staging-guard'
import {
  invalidateVerifiedTreeCache,
  type RecordedSkillTreeStat
} from './bot-skill-copy-stat-cache'
import { digestSkillTree, fingerprintSkillTree } from './bot-skill-copy-digest'

export type StagedManagedSkillCopy = {
  mode: 'missing' | 'replace-link' | 'replace-copy'
  entry: string
  previousName: string | undefined
  source: string
  dest: string
  staged: string
  stagedDirIdentity: DirIdentity
  totalBytes: number
  previous: ManagedSkillCopyEntry | undefined
  liveDigest: string | undefined
  stagedDigest: string
  destStat: RecordedSkillTreeStat | undefined
  sourceStat: RecordedSkillTreeStat
  published: boolean
}

async function validateStagedBeforePublish(item: StagedManagedSkillCopy): Promise<boolean> {
  const dirStat = await lstat(item.staged, { bigint: true }).catch(() => null)
  if (
    !dirStat?.isDirectory() ||
    dirStat.isSymbolicLink() ||
    dirStat.dev !== item.stagedDirIdentity.dev ||
    dirStat.ino !== item.stagedDirIdentity.ino
  ) {
    return false
  }
  if (item.destStat) {
    const live = await fingerprintSkillTree(item.staged, { allowSkippedLinks: false })
    return (
      live.status === 'ok' &&
      live.stat.fingerprint === item.destStat.fingerprint &&
      live.stat.fileCount === item.destStat.fileCount &&
      live.stat.totalBytes === item.destStat.totalBytes &&
      live.stat.maxTimestampMs === item.destStat.maxTimestampMs
    )
  }
  const verified = await digestSkillTree(item.staged, { allowSkippedLinks: false })
  return verified.status === 'ok' && verified.digest === item.stagedDigest
}

function buildFinalEntry(
  item: StagedManagedSkillCopy,
  extraCleanup?: ManagedSkillCopyBackupCleanup
): ManagedSkillCopyEntry {
  const cleanupBackups = mergeCleanupBackups(item.previous?.cleanupBackups, extraCleanup)
  return {
    digest: item.stagedDigest,
    sourceStat: item.sourceStat,
    ...(item.destStat ? { destStat: item.destStat } : {}),
    ...(cleanupBackups ? { cleanupBackups } : {})
  }
}

function restorePreviousRecord(recorded: ManagedSkillCopyMap, item: StagedManagedSkillCopy): void {
  recorded.delete(item.entry)
  if (item.previous) {
    recorded.set(item.previousName ?? item.entry, item.previous)
  }
}

function recordPendingBackupRecovery(
  recorded: ManagedSkillCopyMap,
  item: StagedManagedSkillCopy,
  backupName: string
): void {
  const previous = item.previous!
  recorded.set(item.entry, {
    digest: previous.digest,
    ...(previous.previousDigest ? { previousDigest: previous.previousDigest } : {}),
    pendingBackup: backupName,
    ...(previous.cleanupBackups ? { cleanupBackups: previous.cleanupBackups } : {})
  })
}

async function retirePublishedBackup(
  home: string,
  realHome: string,
  agentSkillsDir: string,
  parentIdentity: DirIdentity,
  backupName: string,
  expectedRecord: ManagedSkillCopyEntry,
  backupDigest: string
): Promise<ManagedSkillCopyBackupCleanup | null> {
  const backup = join(agentSkillsDir, backupName)
  const unverified: ManagedSkillCopyBackupCleanup = {
    name: backupName,
    status: 'unverified',
    digest: backupDigest
  }
  if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
    return unverified
  }
  const state = await verifyPristineSkillTree(backup, expectedRecord)
  if (state !== 'pristine') {
    if (state === 'modified') {
      console.warn(
        '[bots] displaced skill copy backup has local edits after publish; preserving backup',
        backupName
      )
    }
    return unverified
  }
  if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
    return unverified
  }
  const removed = await rm(backup, { recursive: true, force: true })
    .then(() => true)
    .catch(() => false)
  return removed ? null : { name: backupName, status: 'retiring' }
}

async function swapStagedSkillCopy(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  parentIdentity: DirIdentity
  item: StagedManagedSkillCopy
  backupName: string | undefined
  recorded: ManagedSkillCopyMap
  platform: NodeJS.Platform
}): Promise<boolean> {
  const { home, realHome, agentSkillsDir, parentIdentity, item, backupName, recorded, platform } =
    args
  if (
    !(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity)) ||
    !(await validateStagedBeforePublish(item))
  ) {
    restorePreviousRecord(recorded, item)
    return true
  }
  if (item.mode === 'replace-copy') {
    const previous = item.previous!
    const backup = join(agentSkillsDir, backupName!)
    try {
      await renameWithWindowsRetry(item.dest, backup)
    } catch (error) {
      console.warn('[bots] a skill copy could not be displaced', item.entry, error)
      restorePreviousRecord(recorded, item)
      return true
    }
    const displaced = await verifyPristineSkillTree(backup, previous)
    if (displaced !== 'pristine') {
      const restored = await renameWithWindowsRetry(backup, item.dest)
        .then(() => true)
        .catch(() => false)
      if (!restored) {
        recordPendingBackupRecovery(recorded, item, backupName!)
      } else {
        invalidateVerifiedTreeCache(item.dest, platform)
        if (displaced === 'unreadable') {
          restorePreviousRecord(recorded, item)
        } else {
          dropManagedCopyTracking(recorded, item.entry, previous)
        }
      }
      return true
    }
    try {
      await renameWithWindowsRetry(item.staged, item.dest)
      item.published = true
    } catch (error) {
      console.warn('[bots] a staged skill copy could not be published', item.entry, error)
      const restored = await renameWithWindowsRetry(backup, item.dest)
        .then(() => true)
        .catch(() => false)
      if (restored) {
        invalidateVerifiedTreeCache(item.dest, platform)
        restorePreviousRecord(recorded, item)
      } else {
        recordPendingBackupRecovery(recorded, item, backupName!)
      }
      return true
    }
    invalidateVerifiedTreeCache(item.dest, platform)
    // Re-verify right before retirement so a late save through an open handle is never deleted.
    const cleanup = await retirePublishedBackup(
      home,
      realHome,
      agentSkillsDir,
      parentIdentity,
      backupName!,
      previous,
      item.liveDigest!
    )
    recorded.set(item.entry, buildFinalEntry(item, cleanup ?? undefined))
    return true
  }

  try {
    if (
      item.mode === 'replace-link' &&
      !(await removeVerifiedLink(item.dest, item.source, platform))
    ) {
      restorePreviousRecord(recorded, item)
      return true
    }
    await renameWithWindowsRetry(item.staged, item.dest)
    item.published = true
    invalidateVerifiedTreeCache(item.dest, platform)
    return false
  } catch (error) {
    console.warn('[bots] a skill copy could not be published', item.entry, error)
    restorePreviousRecord(recorded, item)
    return true
  }
}

/** Publishes staged skill copies using at most one write-ahead and one final manifest write. */
export async function commitManagedSkillCopies(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  parentIdentity: DirIdentity
  recorded: ManagedSkillCopyMap
  manifestDirty: boolean
  stagedCopies: StagedManagedSkillCopy[]
  platform: NodeJS.Platform
}): Promise<void> {
  const { home, realHome, agentSkillsDir, parentIdentity, recorded, stagedCopies, platform } = args
  let dirty = args.manifestDirty
  try {
    if (stagedCopies.length > 0) {
      const backupNames = new Map<StagedManagedSkillCopy, string>()
      const writeAhead = new Map(recorded)
      for (const item of stagedCopies) {
        if (item.previousName && item.previousName !== item.entry) {
          writeAhead.delete(item.previousName)
        }
        if (item.mode === 'replace-copy') {
          const backupName = skillCopyBackupName(item.entry)
          backupNames.set(item, backupName)
          writeAhead.set(item.entry, {
            digest: item.stagedDigest,
            previousDigest: item.liveDigest,
            pendingBackup: backupName,
            ...(item.previous?.cleanupBackups
              ? { cleanupBackups: item.previous.cleanupBackups }
              : {})
          })
        } else {
          writeAhead.set(item.entry, buildFinalEntry(item))
        }
      }
      await writeManagedSkillCopies(home, realHome, writeAhead)
      recorded.clear()
      for (const [key, value] of writeAhead) {
        recorded.set(key, value)
      }
      dirty = false
      for (const item of stagedCopies) {
        const changed = await swapStagedSkillCopy({
          home,
          realHome,
          agentSkillsDir,
          parentIdentity,
          item,
          backupName: backupNames.get(item),
          recorded,
          platform
        })
        if (changed) {
          dirty = true
        }
      }
    }
    if (dirty) {
      await writeManagedSkillCopies(home, realHome, recorded)
    }
  } finally {
    for (const item of stagedCopies) {
      if (!item.published) {
        await removeStagedDirContained(
          home,
          realHome,
          agentSkillsDir,
          parentIdentity,
          item.staged,
          item.stagedDirIdentity
        )
      }
    }
  }
}

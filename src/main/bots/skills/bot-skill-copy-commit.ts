// Batched write-ahead commit, staged validation, and atomic directory swaps for bot skill copies.
import { lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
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
import { digestSkillTree, fingerprintSkillTree, isSameRealDir } from './bot-skill-copy-tree'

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
  if (!isSameRealDir(dirStat, item.stagedDirIdentity)) {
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
  const { digest, previousDigest, cleanupBackups } = item.previous!
  recorded.set(item.entry, {
    digest,
    ...(previousDigest ? { previousDigest } : {}),
    pendingBackup: backupName,
    ...(cleanupBackups ? { cleanupBackups } : {})
  })
}

async function retirePublishedBackup(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  parentIdentity: DirIdentity
  backupName: string
  expectedRecord: ManagedSkillCopyEntry
  backupDigest: string
}): Promise<ManagedSkillCopyBackupCleanup | null> {
  const { home, realHome, agentSkillsDir, parentIdentity, backupName, expectedRecord } = args
  const backup = join(agentSkillsDir, backupName)
  const unverified: ManagedSkillCopyBackupCleanup = {
    name: backupName,
    status: 'unverified',
    digest: args.backupDigest
  }
  const ok = () => verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity)
  if (!(await ok())) {
    return unverified
  }
  const state = await verifyPristineSkillTree(backup, expectedRecord)
  if (state !== 'pristine' || !(await ok())) {
    if (state === 'modified') {
      console.warn('[bots] displaced skill copy backup has local edits; preserving', backupName)
    }
    return unverified
  }
  const removed = await rm(backup, { recursive: true, force: true }).then(
    () => true,
    () => false
  )
  return removed ? null : { name: backupName, status: 'retiring' }
}

type SkillCopySwap = {
  home: string
  realHome: string
  agentSkillsDir: string
  parentIdentity: DirIdentity
  item: StagedManagedSkillCopy
  recorded: ManagedSkillCopyMap
  platform: NodeJS.Platform
  onIncomplete?: () => void
}

/** Puts the previous record back after a failed swap; like the swaps, returns whether `recorded` changed. */
function abandonSwap({ recorded, item, onIncomplete }: SkillCopySwap): true {
  restorePreviousRecord(recorded, item)
  onIncomplete?.()
  return true
}

/** Moves the previous copy aside, publishes the staged one and retires the previous copy. */
async function swapOverPreviousCopy(swap: SkillCopySwap, backupName: string): Promise<boolean> {
  const { home, realHome, agentSkillsDir, parentIdentity, item, recorded, platform } = swap
  const previous = item.previous!
  const backup = join(agentSkillsDir, backupName)
  const putPreviousBack = (): Promise<boolean> =>
    renameWithWindowsRetry(backup, item.dest).then(
      () => true,
      () => false
    )
  const leaveForRecovery = (): true => {
    recordPendingBackupRecovery(recorded, item, backupName)
    swap.onIncomplete?.()
    return true
  }

  try {
    await renameWithWindowsRetry(item.dest, backup)
  } catch (error) {
    console.warn('[bots] a skill copy could not be displaced', item.entry, error)
    return abandonSwap(swap)
  }
  const displaced = await verifyPristineSkillTree(backup, previous)
  if (displaced !== 'pristine') {
    if (!(await putPreviousBack())) {
      return leaveForRecovery()
    }
    invalidateVerifiedTreeCache(item.dest, platform)
    if (displaced === 'unreadable') {
      return abandonSwap(swap)
    }
    dropManagedCopyTracking(recorded, item.entry, previous)
    return true
  }
  try {
    await renameWithWindowsRetry(item.staged, item.dest)
    item.published = true
  } catch (error) {
    console.warn('[bots] a staged skill copy could not be published', item.entry, error)
    if (!(await putPreviousBack())) {
      return leaveForRecovery()
    }
    invalidateVerifiedTreeCache(item.dest, platform)
    return abandonSwap(swap)
  }
  invalidateVerifiedTreeCache(item.dest, platform)
  // Re-verify right before retirement so a late save through an open handle is never deleted.
  const cleanup = await retirePublishedBackup({
    home,
    realHome,
    agentSkillsDir,
    parentIdentity,
    backupName,
    expectedRecord: previous,
    backupDigest: item.liveDigest!
  })
  if (cleanup?.status === 'retiring') {
    swap.onIncomplete?.()
  }
  recorded.set(item.entry, buildFinalEntry(item, cleanup ?? undefined))
  return true
}

/** Publishes a copy where nothing, or only Orca's own link, is in the way. */
async function publishFirstCopy(swap: SkillCopySwap): Promise<boolean> {
  const { item, platform } = swap
  try {
    if (
      item.mode === 'replace-link' &&
      !(await removeVerifiedLink(item.dest, item.source, platform))
    ) {
      return abandonSwap(swap)
    }
    await renameWithWindowsRetry(item.staged, item.dest)
    item.published = true
    invalidateVerifiedTreeCache(item.dest, platform)
    return false
  } catch (error) {
    console.warn('[bots] a skill copy could not be published', item.entry, error)
    return abandonSwap(swap)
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
  onIncomplete?: () => void
}): Promise<void> {
  const { home, realHome, agentSkillsDir, parentIdentity, recorded, stagedCopies, platform } = args
  const { onIncomplete } = args
  let dirty = args.manifestDirty
  try {
    if (stagedCopies.length > 0) {
      const backupNames = new Map<StagedManagedSkillCopy, string>()
      const writeAhead = new Map(recorded)
      for (const item of stagedCopies) {
        if (item.previousName && item.previousName !== item.entry) {
          writeAhead.delete(item.previousName)
        }
        if (item.mode !== 'replace-copy') {
          writeAhead.set(item.entry, buildFinalEntry(item))
          continue
        }
        const backupName = skillCopyBackupName(item.entry)
        backupNames.set(item, backupName)
        const cleanupBackups = item.previous?.cleanupBackups
        writeAhead.set(item.entry, {
          digest: item.stagedDigest,
          previousDigest: item.liveDigest,
          pendingBackup: backupName,
          ...(cleanupBackups ? { cleanupBackups } : {})
        })
      }
      await writeManagedSkillCopies(home, realHome, writeAhead)
      recorded.clear()
      writeAhead.forEach((value, key) => recorded.set(key, value))
      dirty = false
      for (const item of stagedCopies) {
        const swap: SkillCopySwap = {
          home,
          realHome,
          agentSkillsDir,
          parentIdentity,
          item,
          recorded,
          platform,
          onIncomplete
        }
        // Checked here, not in a helper: nothing may run between the checks and the first rename.
        const ready =
          (await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity)) &&
          (await validateStagedBeforePublish(item))
        const backupName = backupNames.get(item)
        const changed = !ready
          ? abandonSwap(swap)
          : backupName === undefined
            ? await publishFirstCopy(swap)
            : await swapOverPreviousCopy(swap, backupName)
        dirty ||= changed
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

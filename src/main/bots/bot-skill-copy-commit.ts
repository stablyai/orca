// Batched write-ahead commit, staged validation, and atomic directory swaps for bot skill copies.
import { lstat, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
import {
  skillCopyStagingPath,
  verifyPristineSkillTree,
  writeManagedSkillCopies,
  type ManagedSkillCopyEntry,
  type ManagedSkillCopyMap
} from './bot-skill-copy-manifest'
import {
  removeStagedDirContained,
  verifyRealAgentSkillsDir,
  type DirIdentity
} from './bot-skill-copy-staging-guard'
import {
  invalidateVerifiedTreeCache,
  type RecordedSkillTreeStat
} from './bot-skill-copy-stat-cache'
import { digestSkillTree, fingerprintSkillTree, sameSkillPath } from './bot-skill-copy-tree'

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

function errnoCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string'
    ? e.code
    : undefined
}

async function removeVerifiedLink(
  path: string,
  expectedTarget: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  const latest = await lstat(path).catch(() => null)
  const resolved = latest?.isSymbolicLink() ? await realpath(path).catch(() => null) : null
  if (!latest?.isSymbolicLink() || !sameSkillPath(resolved, expectedTarget, platform)) {
    return false
  }
  const remove = async (fn: (target: string) => Promise<void>) => {
    try {
      await fn(path)
      return true
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        return true
      }
      throw error
    }
  }
  // On Windows `rmdir` removes directory junctions and refuses regular files or non-empty dirs.
  if (platform === 'win32') {
    try {
      return await remove(rmdir)
    } catch (error) {
      if (process.platform === 'win32') {
        throw error
      }
    }
  }
  try {
    return await remove(unlink)
  } catch (error) {
    const code = errnoCode(error)
    if (code === 'EPERM' || code === 'EISDIR') {
      return await remove(rmdir)
    }
    throw error
  }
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

function buildFinalEntry(item: StagedManagedSkillCopy): ManagedSkillCopyEntry {
  const entry: ManagedSkillCopyEntry = { digest: item.stagedDigest, sourceStat: item.sourceStat }
  if (item.destStat) {
    entry.destStat = item.destStat
  }
  return entry
}

function restorePreviousRecord(recorded: ManagedSkillCopyMap, item: StagedManagedSkillCopy): void {
  recorded.delete(item.entry)
  if (item.previous) {
    recorded.set(item.previousName ?? item.entry, item.previous)
  }
}

async function swapStagedSkillCopy(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  parentIdentity: DirIdentity
  item: StagedManagedSkillCopy
  recorded: ManagedSkillCopyMap
  platform: NodeJS.Platform
}): Promise<boolean> {
  const { home, realHome, agentSkillsDir, parentIdentity, item, recorded, platform } = args
  if (
    !(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity)) ||
    !(await validateStagedBeforePublish(item))
  ) {
    restorePreviousRecord(recorded, item)
    return true
  }
  if (item.mode === 'replace-copy') {
    const previous = item.previous!
    const backup = skillCopyStagingPath(agentSkillsDir, item.entry, 'old')
    try {
      await renameWithWindowsRetry(item.dest, backup)
    } catch (error) {
      console.warn('[bots] a skill copy could not be displaced', item.entry, error)
      restorePreviousRecord(recorded, item)
      return true
    }
    const displaced = await verifyPristineSkillTree(backup, previous)
    if (displaced !== 'pristine') {
      await renameWithWindowsRetry(backup, item.dest).catch(() => {})
      if (displaced === 'unreadable') {
        restorePreviousRecord(recorded, item)
      } else {
        recorded.delete(item.entry)
      }
      return true
    }
    try {
      await renameWithWindowsRetry(item.staged, item.dest)
      item.published = true
    } catch (error) {
      console.warn('[bots] a staged skill copy could not be published', item.entry, error)
      await renameWithWindowsRetry(backup, item.dest).catch(() => {})
      restorePreviousRecord(recorded, item)
      return true
    }
    invalidateVerifiedTreeCache(item.dest, platform)
    recorded.set(item.entry, buildFinalEntry(item))
    // Re-verify right before retirement so a late save through an open handle is never deleted.
    if (
      (await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity)) &&
      (await verifyPristineSkillTree(backup, previous)) === 'pristine'
    ) {
      await rm(backup, { recursive: true, force: true }).catch(() => {})
    }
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
      const writeAhead = new Map(recorded)
      for (const item of stagedCopies) {
        if (item.previousName && item.previousName !== item.entry) {
          writeAhead.delete(item.previousName)
        }
        writeAhead.set(
          item.entry,
          item.mode === 'replace-copy'
            ? { digest: item.stagedDigest, previousDigest: item.liveDigest }
            : buildFinalEntry(item)
        )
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

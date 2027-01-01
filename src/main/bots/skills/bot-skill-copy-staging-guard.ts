// Destination directory containment verification and orphan pruning for bot skill copies.
import type { BigIntStats } from 'node:fs'
import { lstat, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '#shared/bots/sharing/bot-package'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import {
  dropManagedCopyTracking,
  matchesManagedCopyDigest,
  mergeCleanupBackups,
  skillCopyBackupName,
  verifyPristineSkillTree,
  writeManagedSkillCopies,
  type ManagedSkillCopyEntry,
  type ManagedSkillCopyMap
} from './bot-skill-copy-manifest'
import { invalidateVerifiedTreeCache, readSkillTreeDigestFast } from './bot-skill-copy-stat-cache'
import { inspectPathState, normalizeSkillEntryKey, sameSkillPath } from './bot-skill-copy-tree'

export type DirIdentity = { dev: bigint; ino: bigint }

/** Names a real folder, so a later check notices another one put in its place. */
export function dirIdentityOf(stat: BigIntStats | null): DirIdentity | null {
  return stat?.isDirectory() && !stat.isSymbolicLink() ? { dev: stat.dev, ino: stat.ino } : null
}

export async function verifyRealAgentSkillsDir(
  home: string,
  realHome: string,
  agentSkillsDir: string,
  expected: DirIdentity
): Promise<boolean> {
  if ((await realFolderUnderRoot(home, realHome, ['.agents', 'skills'])) !== 'real') {
    return false
  }
  const current = await lstat(agentSkillsDir, { bigint: true }).catch(() => null)
  return (
    current !== null &&
    current.isDirectory() &&
    !current.isSymbolicLink() &&
    current.dev === expected.dev &&
    current.ino === expected.ino
  )
}

export async function isRealContainedDir(
  path: string,
  stat: { isDirectory(): boolean; isSymbolicLink(): boolean },
  platform: NodeJS.Platform
): Promise<boolean> {
  return (
    stat.isDirectory() &&
    !stat.isSymbolicLink() &&
    sameSkillPath(await realpath(path).catch(() => null), path, platform)
  )
}

export async function removeVerifiedLink(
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
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return true
      }
      throw error
    }
  }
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
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'EPERM' || code === 'EISDIR') {
      return await remove(rmdir)
    }
    throw error
  }
}

/** Removes a staging directory only if the parent `.agents/skills` identity still holds and
 *  (when known) the staged directory itself still matches the dev/ino created by this run. */
export async function removeStagedDirContained(
  home: string,
  realHome: string,
  agentSkillsDir: string,
  parentIdentity: DirIdentity,
  staged: string,
  expectedStagedIdentity?: DirIdentity
): Promise<void> {
  if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
    return
  }
  const stat = await lstat(staged, { bigint: true }).catch(() => null)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) {
    return
  }
  if (
    expectedStagedIdentity &&
    (stat.dev !== expectedStagedIdentity.dev || stat.ino !== expectedStagedIdentity.ino)
  ) {
    return
  }
  await rm(staged, { recursive: true, force: true }).catch(() => {})
}

type PruneCandidate = {
  entry: string
  record: ManagedSkillCopyEntry
  dest: string
  backupName: string
}

async function sourceSkillAbsence(
  realHome: string,
  entry: string
): Promise<'absent' | 'present' | 'unreadable'> {
  const dirState = await inspectPathState(join(realHome, BOT_OWN_SKILLS_FOLDER, entry))
  if (dirState.state !== 'present') {
    return dirState.state === 'missing' ? 'absent' : 'unreadable'
  }
  if (!dirState.stat.isDirectory() || dirState.stat.isSymbolicLink()) {
    return 'absent'
  }
  const file = await inspectPathState(join(realHome, BOT_OWN_SKILLS_FOLDER, entry, 'SKILL.md'))
  return file.state === 'missing'
    ? 'absent'
    : file.state === 'unreadable'
      ? 'unreadable'
      : 'present'
}

type PruneArgs = {
  home: string
  realHome: string
  agentSkillsDir: string
  recorded: ManagedSkillCopyMap
  activeKeys: ReadonlySet<string>
  onlyKeys?: ReadonlySet<string>
  platform: NodeJS.Platform
  onIncomplete?: () => void
}

/** Removes tracked managed copies whose source skill is confirmed absent from `skills/`. Retains
 *  tracking on unreadable parents, locked folders, or failed deletes/restores so later launches retry. */
export async function pruneOrphanedSkillCopies(args: PruneArgs): Promise<boolean> {
  const { home, realHome, agentSkillsDir, recorded, activeKeys, onlyKeys, platform } = args
  const { onIncomplete } = args
  const isCandidate = (entry: string, record: ManagedSkillCopyEntry) => {
    const key = normalizeSkillEntryKey(entry, platform)
    return !record.pendingBackup && !activeKeys.has(key) && (!onlyKeys || onlyKeys.has(key))
  }
  if (![...recorded.entries()].some(([entry, record]) => isCandidate(entry, record))) {
    return false
  }
  const parentState = await inspectPathState(join(home, '.agents', 'skills'))
  if (parentState.state === 'unreadable') {
    onIncomplete?.()
    return false
  }
  const agentsDirState =
    parentState.state === 'present'
      ? await realFolderUnderRoot(home, realHome, ['.agents', 'skills'])
      : 'missing'
  const parentStat =
    agentsDirState === 'real'
      ? await lstat(agentSkillsDir, { bigint: true }).catch(() => null)
      : null
  const parentIdentity = dirIdentityOf(parentStat)
  const { claimed, droppedRecords } = await claimOrphanedCopies(args, isCandidate, {
    state: parentState.state,
    agentsDirState,
    identity: parentIdentity
  })
  if (!parentIdentity || claimed.length === 0) {
    return droppedRecords
  }
  let changed = droppedRecords
  for (const candidate of claimed) {
    const result = await removeOrphanedCopy(args, parentIdentity, candidate)
    changed ||= result === 'changed'
    if (result === 'parent-replaced') {
      break
    }
  }
  return changed
}

/** Finds copies whose skill is gone and that are still as Orca left them, and saves their backup names.
 *  Stops tracking copies that are gone or that somebody changed. */
async function claimOrphanedCopies(
  args: PruneArgs,
  isCandidate: (entry: string, record: ManagedSkillCopyEntry) => boolean,
  parent: {
    state: 'present' | 'missing'
    agentsDirState: Awaited<ReturnType<typeof realFolderUnderRoot>>
    identity: DirIdentity | null
  }
): Promise<{ claimed: readonly PruneCandidate[]; droppedRecords: boolean }> {
  const { home, realHome, agentSkillsDir, recorded, platform, onIncomplete } = args
  const candidates: PruneCandidate[] = []
  let droppedRecords = false
  for (const [entry, record] of recorded.entries()) {
    if (!isCandidate(entry, record)) {
      continue
    }
    const absence = await sourceSkillAbsence(realHome, entry)
    if (absence !== 'absent') {
      if (absence === 'unreadable') {
        onIncomplete?.()
      }
      continue
    }
    if (!parent.identity) {
      if (parent.state === 'missing') {
        recorded.delete(entry)
        droppedRecords = true
      } else if (parent.agentsDirState !== 'other') {
        onIncomplete?.()
      }
      continue
    }
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parent.identity))) {
      onIncomplete?.()
      break
    }
    const dest = join(agentSkillsDir, entry)
    const destState = await inspectPathState(dest)
    if (destState.state === 'unreadable') {
      onIncomplete?.()
      continue
    }
    if (destState.state === 'missing') {
      droppedRecords = dropManagedCopyTracking(recorded, entry, record) || droppedRecords
      continue
    }
    if (await isRealContainedDir(dest, destState.stat, platform)) {
      const cleanRecord = record.previousDigest === undefined
      const current = await readSkillTreeDigestFast({
        dir: dest,
        allowSkippedLinks: false,
        expectedDigest: cleanRecord ? record.digest : undefined,
        recordedStat: cleanRecord ? record.destStat : undefined,
        platform
      })
      if (current.status === 'unreadable' || current.status === 'limit') {
        if (current.status === 'unreadable') {
          onIncomplete?.()
        }
        continue
      }
      if (current.status === 'ok' && matchesManagedCopyDigest(record, current.digest)) {
        candidates.push({ entry, record, dest, backupName: skillCopyBackupName(entry) })
        continue
      }
    }
    droppedRecords = dropManagedCopyTracking(recorded, entry, record) || droppedRecords
  }
  // Saved here, so nothing runs between the last check and the write.
  const saved = candidates.length > 0 && (await recordPruneBackups(args, candidates))
  return { claimed: saved ? candidates : [], droppedRecords }
}

/** Saves the backup names before any folder moves, so a crash midway can be recovered. */
async function recordPruneBackups(
  { home, realHome, recorded, onIncomplete }: PruneArgs,
  candidates: readonly PruneCandidate[]
): Promise<boolean> {
  const writeAhead = new Map(recorded)
  for (const { entry, record, backupName } of candidates) {
    writeAhead.set(entry, { ...record, pendingBackup: backupName })
  }
  try {
    await writeManagedSkillCopies(home, realHome, writeAhead)
  } catch (error) {
    console.warn('[bots] skill copy manifest could not record prune backup', error)
    onIncomplete?.()
    return false
  }
  candidates.forEach(({ entry }) => recorded.set(entry, writeAhead.get(entry)!))
  return true
}

/** Moves one copy aside, checks it again there, then deletes it, or puts it back if it changed. */
async function removeOrphanedCopy(
  args: PruneArgs,
  parentIdentity: DirIdentity,
  { entry, record, dest, backupName }: PruneCandidate
): Promise<'changed' | 'unchanged' | 'parent-replaced'> {
  const { home, realHome, agentSkillsDir, recorded, platform, onIncomplete } = args
  if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
    onIncomplete?.()
    return 'parent-replaced'
  }
  const trash = join(agentSkillsDir, backupName)
  try {
    await renameWithWindowsRetry(dest, trash)
  } catch {
    recorded.set(entry, record)
    onIncomplete?.()
    return 'changed'
  }
  const displaced = await verifyPristineSkillTree(trash, record)
  if (displaced === 'pristine') {
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
      onIncomplete?.()
      return 'parent-replaced'
    }
    try {
      await rm(trash, { recursive: true, force: true })
      invalidateVerifiedTreeCache(dest, platform)
      dropManagedCopyTracking(recorded, entry, record)
    } catch {
      // `trash` was already proven pristine before `rm` started; never restore a half-deleted tree.
      invalidateVerifiedTreeCache(dest, platform)
      recorded.set(entry, {
        digest: record.digest,
        cleanupBackups: mergeCleanupBackups(record.cleanupBackups, {
          name: backupName,
          status: 'retiring'
        })
      })
      onIncomplete?.()
    }
  } else {
    const restored = await renameWithWindowsRetry(trash, dest)
      .then(() => true)
      .catch(() => false)
    if (!restored) {
      onIncomplete?.()
      return 'unchanged'
    }
    invalidateVerifiedTreeCache(dest, platform)
    if (displaced === 'unreadable') {
      recorded.set(entry, record)
      onIncomplete?.()
    } else {
      dropManagedCopyTracking(recorded, entry, record)
    }
  }
  return 'changed'
}

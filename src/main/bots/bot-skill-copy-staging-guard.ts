// Destination directory containment verification and orphan pruning for bot skill copies.
import { lstat, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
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
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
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
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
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

async function isSourceSkillConfirmedAbsent(realHome: string, entry: string): Promise<boolean> {
  const dirState = await inspectPathState(join(realHome, BOT_OWN_SKILLS_FOLDER, entry))
  if (dirState.state !== 'present') {
    return dirState.state === 'missing'
  }
  if (!dirState.stat.isDirectory() || dirState.stat.isSymbolicLink()) {
    return true
  }
  return (
    (await inspectPathState(join(realHome, BOT_OWN_SKILLS_FOLDER, entry, 'SKILL.md'))).state ===
    'missing'
  )
}

/** Removes tracked managed copies whose source skill is confirmed absent from `skills/`. Retains
 *  tracking on unreadable parents, locked folders, or failed deletes/restores so later launches retry. */
export async function pruneOrphanedSkillCopies(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  recorded: ManagedSkillCopyMap
  activeKeys: ReadonlySet<string>
  platform: NodeJS.Platform
}): Promise<boolean> {
  const { home, realHome, agentSkillsDir, recorded, activeKeys, platform } = args
  let hasOrphanCandidate = false
  for (const [entry, record] of recorded.entries()) {
    if (!record.pendingBackup && !activeKeys.has(normalizeSkillEntryKey(entry, platform))) {
      hasOrphanCandidate = true
      break
    }
  }
  if (!hasOrphanCandidate) {
    return false
  }
  let changed = false
  const parentState = await inspectPathState(join(home, '.agents', 'skills'))
  if (parentState.state === 'unreadable') {
    return false
  }
  const agentsDirReal =
    parentState.state === 'present' &&
    (await realFolderUnderRoot(home, realHome, ['.agents', 'skills'])) === 'real'
  const parentStat = agentsDirReal
    ? await lstat(agentSkillsDir, { bigint: true }).catch(() => null)
    : null
  const parentIdentity: DirIdentity | null =
    parentStat?.isDirectory() && !parentStat.isSymbolicLink()
      ? { dev: parentStat.dev, ino: parentStat.ino }
      : null
  const candidates: PruneCandidate[] = []
  for (const [entry, record] of recorded.entries()) {
    if (record.pendingBackup || activeKeys.has(normalizeSkillEntryKey(entry, platform))) {
      continue
    }
    if (!(await isSourceSkillConfirmedAbsent(realHome, entry))) {
      continue
    }
    if (!parentIdentity) {
      if (parentState.state === 'missing') {
        recorded.delete(entry)
        changed = true
      }
      continue
    }
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
      break
    }
    const dest = join(agentSkillsDir, entry)
    const destState = await inspectPathState(dest)
    if (destState.state === 'unreadable') {
      continue
    }
    if (destState.state === 'missing') {
      if (dropManagedCopyTracking(recorded, entry, record)) {
        changed = true
      }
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
        continue
      }
      if (current.status === 'ok' && matchesManagedCopyDigest(record, current.digest)) {
        candidates.push({ entry, record, dest, backupName: skillCopyBackupName(entry) })
        continue
      }
    }
    if (dropManagedCopyTracking(recorded, entry, record)) {
      changed = true
    }
  }
  if (candidates.length === 0 || !parentIdentity) {
    return changed
  }
  const writeAhead = new Map(recorded)
  for (const candidate of candidates) {
    writeAhead.set(candidate.entry, { ...candidate.record, pendingBackup: candidate.backupName })
  }
  try {
    await writeManagedSkillCopies(home, realHome, writeAhead)
  } catch (error) {
    console.warn('[bots] skill copy manifest could not record prune backup', error)
    return changed
  }
  for (const candidate of candidates) {
    recorded.set(candidate.entry, writeAhead.get(candidate.entry)!)
  }
  for (const { entry, record, dest, backupName } of candidates) {
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
      break
    }
    const trash = join(agentSkillsDir, backupName)
    try {
      await renameWithWindowsRetry(dest, trash)
    } catch {
      recorded.set(entry, record)
      changed = true
      continue
    }
    const displaced = await verifyPristineSkillTree(trash, record)
    if (displaced === 'pristine') {
      if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
        break
      }
      try {
        await rm(trash, { recursive: true, force: true })
        invalidateVerifiedTreeCache(dest, platform)
        dropManagedCopyTracking(recorded, entry, record)
        changed = true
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
        changed = true
      }
    } else {
      const restored = await renameWithWindowsRetry(trash, dest)
        .then(() => true)
        .catch(() => false)
      if (!restored) {
        continue
      }
      invalidateVerifiedTreeCache(dest, platform)
      if (displaced === 'unreadable') {
        recorded.set(entry, record)
      } else {
        dropManagedCopyTracking(recorded, entry, record)
      }
      changed = true
    }
  }
  return changed
}

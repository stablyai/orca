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

/** Removes tracked managed copies whose source skill is confirmed absent from `skills/`. Retains
 *  tracking on unreadable parents, locked folders, or failed deletes/restores so later launches retry. */
export async function pruneOrphanedSkillCopies(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  recorded: ManagedSkillCopyMap
  activeKeys: ReadonlySet<string>
  onlyKeys?: ReadonlySet<string>
  platform: NodeJS.Platform
  onIncomplete?: () => void
}): Promise<boolean> {
  const { home, realHome, agentSkillsDir, recorded, activeKeys, onlyKeys, platform } = args
  const { onIncomplete } = args
  const isCandidate = (entry: string, record: ManagedSkillCopyEntry) => {
    const key = normalizeSkillEntryKey(entry, platform)
    return !record.pendingBackup && !activeKeys.has(key) && (!onlyKeys || onlyKeys.has(key))
  }
  if (![...recorded.entries()].some(([entry, record]) => isCandidate(entry, record))) {
    return false
  }
  let changed = false
  const parentState = await inspectPathState(join(home, '.agents', 'skills'))
  if (parentState.state === 'unreadable') {
    onIncomplete?.()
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
    const key = normalizeSkillEntryKey(entry, platform)
    if (record.pendingBackup || activeKeys.has(key) || (onlyKeys && !onlyKeys.has(key))) {
      continue
    }
    const absence = await sourceSkillAbsence(realHome, entry)
    if (absence !== 'absent') {
      if (absence === 'unreadable') {
        onIncomplete?.()
      }
      continue
    }
    if (!parentIdentity) {
      if (parentState.state === 'missing') {
        recorded.delete(entry)
        changed = true
      } else if (agentsDirReal) {
        onIncomplete?.()
      }
      continue
    }
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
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
      changed = dropManagedCopyTracking(recorded, entry, record) || changed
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
    changed = dropManagedCopyTracking(recorded, entry, record) || changed
  }
  if (!parentIdentity || candidates.length === 0) {
    return changed
  }
  const writeAhead = new Map(recorded)
  for (const { entry, record, backupName } of candidates) {
    writeAhead.set(entry, { ...record, pendingBackup: backupName })
  }
  try {
    await writeManagedSkillCopies(home, realHome, writeAhead)
  } catch (error) {
    console.warn('[bots] skill copy manifest could not record prune backup', error)
    onIncomplete?.()
    return changed
  }
  candidates.forEach(({ entry }) => recorded.set(entry, writeAhead.get(entry)!))
  for (const { entry, record, dest, backupName } of candidates) {
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
      onIncomplete?.()
      break
    }
    const trash = join(agentSkillsDir, backupName)
    try {
      await renameWithWindowsRetry(dest, trash)
    } catch {
      recorded.set(entry, record)
      changed = true
      onIncomplete?.()
      continue
    }
    const displaced = await verifyPristineSkillTree(trash, record)
    if (displaced === 'pristine') {
      if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
        onIncomplete?.()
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
        onIncomplete?.()
        continue
      }
      invalidateVerifiedTreeCache(dest, platform)
      if (displaced === 'unreadable') {
        recorded.set(entry, record)
        onIncomplete?.()
      } else {
        dropManagedCopyTracking(recorded, entry, record)
      }
      changed = true
    }
  }
  return changed
}

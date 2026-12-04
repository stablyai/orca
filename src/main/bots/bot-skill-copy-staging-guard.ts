// Destination directory containment verification and orphan pruning for bot skill copies.
import { lstat, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
import {
  isSourceSkillConfirmedAbsent,
  matchesManagedCopyDigest,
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
      recorded.delete(entry)
      changed = true
      continue
    }
    if (
      destState.stat.isDirectory() &&
      !destState.stat.isSymbolicLink() &&
      sameSkillPath(await realpath(dest).catch(() => null), dest, platform)
    ) {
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
    recorded.delete(entry)
    changed = true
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
        recorded.delete(entry)
        changed = true
      } catch {
        const restored = await renameWithWindowsRetry(trash, dest)
          .then(() => true)
          .catch(() => false)
        if (restored) {
          invalidateVerifiedTreeCache(dest, platform)
          recorded.set(entry, record)
          changed = true
        }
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
        recorded.delete(entry)
      }
      changed = true
    }
  }
  return changed
}

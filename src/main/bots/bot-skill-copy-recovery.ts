// Crash and failed-restore recovery for displaced `.orca-old-*` bot skill copy backups.
import { lstat, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
import {
  verifyPristineSkillTree,
  type ManagedSkillCopyEntry,
  type ManagedSkillCopyMap
} from './bot-skill-copy-manifest'
import { verifyRealAgentSkillsDir, type DirIdentity } from './bot-skill-copy-staging-guard'
import { invalidateVerifiedTreeCache } from './bot-skill-copy-stat-cache'
import { inspectPathState, sameSkillPath } from './bot-skill-copy-tree'

function withoutPendingBackup(record: ManagedSkillCopyEntry): ManagedSkillCopyEntry {
  const { pendingBackup: _ignored, ...rest } = record
  return rest
}

/** Recovers displaced `.orca-old-*` backups recorded before a crash or failed restore.
 *  Leaves `pendingBackup` intact when restoration fails or a modified backup conflicts with `dest`. */
export async function recoverPendingSkillCopyBackups(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  recorded: ManagedSkillCopyMap
  platform: NodeJS.Platform
}): Promise<boolean> {
  const { home, realHome, agentSkillsDir, recorded, platform } = args
  const pendingEntries = [...recorded.entries()].filter(([, record]) => record.pendingBackup)
  if (pendingEntries.length === 0) {
    return false
  }
  const parentState = await inspectPathState(join(home, '.agents', 'skills'))
  if (parentState.state === 'unreadable') {
    return false
  }
  let changed = false
  if (parentState.state === 'missing') {
    for (const [entry, record] of pendingEntries) {
      recorded.set(entry, withoutPendingBackup(record))
      changed = true
    }
    return changed
  }
  const agentsDirReal =
    (await realFolderUnderRoot(home, realHome, ['.agents', 'skills'])) === 'real'
  const parentStat = agentsDirReal
    ? await lstat(agentSkillsDir, { bigint: true }).catch(() => null)
    : null
  const parentIdentity: DirIdentity | null =
    parentStat?.isDirectory() && !parentStat.isSymbolicLink()
      ? { dev: parentStat.dev, ino: parentStat.ino }
      : null
  if (!parentIdentity) {
    return false
  }
  for (const [entry, record] of pendingEntries) {
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
      break
    }
    const backup = join(agentSkillsDir, record.pendingBackup!)
    const dest = join(agentSkillsDir, entry)
    const [backupState, destState] = await Promise.all([
      inspectPathState(backup),
      inspectPathState(dest)
    ])
    if (backupState.state === 'unreadable' || destState.state === 'unreadable') {
      continue
    }
    if (backupState.state === 'missing') {
      recorded.set(entry, withoutPendingBackup(record))
      changed = true
      continue
    }
    const isRealBackupDir =
      backupState.stat.isDirectory() &&
      !backupState.stat.isSymbolicLink() &&
      sameSkillPath(await realpath(backup).catch(() => null), backup, platform)
    if (!isRealBackupDir) {
      recorded.set(entry, withoutPendingBackup(record))
      changed = true
      continue
    }
    if (destState.state === 'missing') {
      try {
        await renameWithWindowsRetry(backup, dest)
        invalidateVerifiedTreeCache(dest, platform)
        recorded.set(entry, withoutPendingBackup(record))
        changed = true
      } catch (error) {
        console.warn('[bots] skill copy backup could not be restored', entry, error)
      }
      continue
    }
    // Both `dest` and `backup` exist: retire `backup` only after full SHA-256 proves it pristine.
    const verified = await verifyPristineSkillTree(backup, record)
    if (verified === 'pristine') {
      if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
        break
      }
      const retired = await rm(backup, { recursive: true, force: true })
        .then(() => true)
        .catch(() => false)
      if (retired) {
        recorded.set(entry, withoutPendingBackup(record))
        changed = true
      }
    } else if (verified === 'modified') {
      console.warn(
        '[bots] displaced skill copy backup has local edits while destination exists; preserving both',
        entry
      )
    }
  }
  return changed
}

// Crash, failed-restore, and post-publish retirement recovery for `.orca-old-*` skill backups.
import { lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import {
  mergeCleanupBackups,
  verifyPristineSkillTree,
  type ManagedSkillCopyBackupCleanup,
  type ManagedSkillCopyEntry,
  type ManagedSkillCopyMap
} from './bot-skill-copy-manifest'
import {
  dirIdentityOf,
  isRealContainedDir,
  verifyRealAgentSkillsDir,
  type DirIdentity
} from './bot-skill-copy-staging-guard'
import { invalidateVerifiedTreeCache } from './bot-skill-copy-stat-cache'
import { inspectPathState } from './bot-skill-copy-tree'

function withBackupFields(
  record: ManagedSkillCopyEntry,
  fields: {
    pendingBackup?: string
    previousDigest?: string
    cleanupBackups?: ManagedSkillCopyBackupCleanup[]
  }
): ManagedSkillCopyEntry {
  const { pendingBackup: _p, previousDigest: _d, cleanupBackups: _c, ...rest } = record
  return {
    ...rest,
    ...(fields.previousDigest ? { previousDigest: fields.previousDigest } : {}),
    ...(fields.pendingBackup ? { pendingBackup: fields.pendingBackup } : {}),
    ...(fields.cleanupBackups?.length ? { cleanupBackups: fields.cleanupBackups } : {})
  }
}

function clearPendingBackup(
  record: ManagedSkillCopyEntry,
  extraCleanup?: ManagedSkillCopyBackupCleanup
): ManagedSkillCopyEntry {
  return withBackupFields(record, {
    previousDigest: record.previousDigest,
    cleanupBackups: mergeCleanupBackups(record.cleanupBackups, extraCleanup)
  })
}

async function removeBackupDir(backup: string): Promise<boolean> {
  return rm(backup, { recursive: true, force: true })
    .then(() => true)
    .catch(() => false)
}

async function recoverCleanupBackups(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  parentIdentity: DirIdentity
  entry: string
  cleanups: readonly ManagedSkillCopyBackupCleanup[]
  pendingBackup: string | undefined
  platform: NodeJS.Platform
  onIncomplete?: () => void
}): Promise<{
  cleanups: ManagedSkillCopyBackupCleanup[] | undefined
  changed: boolean
  parentInvalid: boolean
}> {
  const { home, realHome, agentSkillsDir, parentIdentity, entry, cleanups, pendingBackup } = args
  const { platform, onIncomplete } = args
  const remaining: ManagedSkillCopyBackupCleanup[] = []
  let changed = false
  const verifyParent = () =>
    verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity)
  const abort = (index: number) => {
    remaining.push(...cleanups.slice(index))
    onIncomplete?.()
    return { cleanups: remaining.length > 0 ? remaining : undefined, changed, parentInvalid: true }
  }
  for (let i = 0; i < cleanups.length; i += 1) {
    const item = cleanups[i]
    if (item.name === pendingBackup) {
      remaining.push(item)
      continue
    }
    if (!(await verifyParent())) {
      return abort(i)
    }
    const backup = join(agentSkillsDir, item.name)
    const backupState = await inspectPathState(backup)
    if (backupState.state === 'unreadable') {
      onIncomplete?.()
      remaining.push(item)
      continue
    }
    if (
      backupState.state === 'missing' ||
      !(await isRealContainedDir(backup, backupState.stat, platform))
    ) {
      changed = true
      continue
    }
    if (item.status === 'unverified') {
      const verified = await verifyPristineSkillTree(backup, { digest: item.digest })
      if (verified !== 'pristine') {
        if (verified === 'modified') {
          console.warn(
            '[bots] displaced skill copy backup has local edits; preserving backup',
            entry,
            item.name
          )
        } else {
          onIncomplete?.()
        }
        remaining.push(item)
        continue
      }
    }
    if (!(await verifyParent())) {
      return abort(i)
    }
    if (await removeBackupDir(backup)) {
      changed = true
    } else {
      onIncomplete?.()
      if (item.status === 'unverified') {
        remaining.push({ name: item.name, status: 'retiring' })
        changed = true
      } else {
        remaining.push(item)
      }
    }
  }
  return { cleanups: remaining.length > 0 ? remaining : undefined, changed, parentInvalid: false }
}

type RecoverArgs = {
  home: string
  realHome: string
  agentSkillsDir: string
  recorded: ManagedSkillCopyMap
  platform: NodeJS.Platform
  onIncomplete?: () => void
}

/** Puts one backup back where its copy is gone, or retires it where the published copy is in place. */
async function recoverPendingBackup(
  args: RecoverArgs,
  parentIdentity: DirIdentity,
  entry: string,
  record: ManagedSkillCopyEntry,
  backupName: string
): Promise<'changed' | 'unchanged' | 'parent-replaced'> {
  const { home, realHome, agentSkillsDir, recorded, platform, onIncomplete } = args
  const backup = join(agentSkillsDir, backupName)
  const dest = join(agentSkillsDir, entry)
  const [backupState, destState] = await Promise.all([
    inspectPathState(backup),
    inspectPathState(dest)
  ])
  if (backupState.state === 'unreadable' || destState.state === 'unreadable') {
    onIncomplete?.()
    return 'unchanged'
  }
  if (
    backupState.state === 'missing' ||
    !(await isRealContainedDir(backup, backupState.stat, platform))
  ) {
    recorded.set(entry, clearPendingBackup(record))
    return 'changed'
  }
  if (destState.state === 'missing') {
    try {
      await renameWithWindowsRetry(backup, dest)
      invalidateVerifiedTreeCache(dest, platform)
      recorded.set(entry, clearPendingBackup(record))
      return 'changed'
    } catch (error) {
      console.warn('[bots] skill copy backup could not be restored', entry, error)
      onIncomplete?.()
      return 'unchanged'
    }
  }
  // Both `dest` and `backup` exist: retire `backup` only after full SHA-256 proves it pristine.
  const verified = await verifyPristineSkillTree(backup, record)
  if (verified === 'pristine') {
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
      onIncomplete?.()
      return 'parent-replaced'
    }
    const retired = await removeBackupDir(backup)
    if (!retired) {
      onIncomplete?.()
    }
    recorded.set(
      entry,
      clearPendingBackup(record, retired ? undefined : { name: backupName, status: 'retiring' })
    )
    return 'changed'
  }
  if (verified === 'unreadable') {
    onIncomplete?.()
  } else if (verified === 'modified') {
    const publishedDestIntact =
      record.previousDigest !== undefined &&
      record.previousDigest !== record.digest &&
      (await isRealContainedDir(dest, destState.stat, platform)) &&
      (await verifyPristineSkillTree(dest, { digest: record.digest })) === 'pristine'
    if (publishedDestIntact) {
      console.warn(
        '[bots] displaced skill copy backup has local edits after publish; preserving backup',
        entry,
        backupName
      )
      const cleanup: ManagedSkillCopyBackupCleanup = {
        name: backupName,
        status: 'unverified',
        digest: record.previousDigest!
      }
      recorded.set(
        entry,
        withBackupFields(record, {
          cleanupBackups: mergeCleanupBackups(record.cleanupBackups, cleanup)
        })
      )
      return 'changed'
    }

    console.warn(
      '[bots] displaced skill copy backup has local edits while destination exists; preserving both',
      entry
    )
  }
  return 'unchanged'
}

/** Recovers displaced `.orca-old-*` backups from crashes, failed restores, or interrupted deletes.
 *  Keeps `pendingBackup` only when restoration failed or a modified backup conflicts with `dest`. */
export async function recoverPendingSkillCopyBackups(args: RecoverArgs): Promise<boolean> {
  const { home, realHome, agentSkillsDir, recorded, platform, onIncomplete } = args
  const pendingEntries = [...recorded.entries()].filter(
    ([, record]) => record.pendingBackup || (record.cleanupBackups?.length ?? 0) > 0
  )
  if (pendingEntries.length === 0) {
    return false
  }
  const parentState = await inspectPathState(join(home, '.agents', 'skills'))
  if (parentState.state === 'unreadable') {
    onIncomplete?.()
    return false
  }
  let changed = false
  if (parentState.state === 'missing') {
    for (const [entry, record] of pendingEntries) {
      recorded.set(entry, withBackupFields(record, { previousDigest: record.previousDigest }))
      changed = true
    }
    return changed
  }
  const agentsDirState = await realFolderUnderRoot(home, realHome, ['.agents', 'skills'])
  const parentStat =
    agentsDirState === 'real'
      ? await lstat(agentSkillsDir, { bigint: true }).catch(() => null)
      : null
  const parentIdentity = dirIdentityOf(parentStat)
  if (!parentIdentity) {
    if (agentsDirState !== 'other') {
      onIncomplete?.()
    }
    return false
  }
  for (const [entry, initialRecord] of pendingEntries) {
    if (!(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, parentIdentity))) {
      onIncomplete?.()
      break
    }
    let record = initialRecord
    if (record.cleanupBackups?.length) {
      const cleaned = await recoverCleanupBackups({
        home,
        realHome,
        agentSkillsDir,
        parentIdentity,
        entry,
        cleanups: record.cleanupBackups,
        pendingBackup: record.pendingBackup,
        platform,
        onIncomplete
      })
      if (cleaned.changed) {
        record = withBackupFields(record, {
          pendingBackup: record.pendingBackup,
          previousDigest: record.previousDigest,
          cleanupBackups: cleaned.cleanups
        })
        recorded.set(entry, record)
        changed = true
      }
      if (cleaned.parentInvalid) {
        break
      }
    }
    if (!record.pendingBackup) {
      continue
    }
    const result = await recoverPendingBackup(
      args,
      parentIdentity,
      entry,
      record,
      record.pendingBackup
    )
    changed ||= result === 'changed'
    if (result === 'parent-replaced') {
      break
    }
  }
  return changed
}

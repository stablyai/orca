// Synchronizes and prunes Orca-managed real directory copies of a bot's own skills under
// `.agents/skills` for Antigravity on Windows (where `agy` skips junctions/symlinks).
import { lstat, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
import {
  isSourceSkillConfirmedAbsent,
  matchesManagedCopyDigest,
  skillCopyStagingPath,
  verifyPristineSkillTree,
  type ManagedSkillCopyEntry,
  type ManagedSkillCopyMap
} from './bot-skill-copy-manifest'
import {
  copySkillTreeContained,
  digestSkillTree,
  inspectPathState,
  normalizeSkillEntryKey,
  sameSkillPath
} from './bot-skill-copy-tree'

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

export type SyncManagedCopyResult =
  | { status: 'synced' }
  | { status: 'unchanged' }
  | { status: 'missing' }
  | { status: 'unreadable' }
  | { status: 'user-owned' }
  | { status: 'skipped' }

/** Synchronizes one skill copy in `agentSkillsDir` using write-ahead manifest recording and
 *  post-displacement verification so user edits and failed manifest writes never lose data. */
export async function syncManagedSkillCopy(args: {
  home: string
  realHome: string
  source: string
  agentSkillsDir: string
  entry: string
  recorded: ManagedSkillCopyEntry | undefined
  createIfMissing: boolean
  platform: NodeJS.Platform
  persistManifest: (next: ManagedSkillCopyEntry | null) => Promise<void>
}): Promise<SyncManagedCopyResult> {
  const { home, realHome, source, agentSkillsDir, entry, recorded, createIfMissing } = args
  const { platform, persistManifest } = args
  const dest = join(agentSkillsDir, entry)
  const destState = await inspectPathState(dest)
  if (destState.state === 'unreadable') {
    return { status: 'unreadable' }
  }
  let mode: 'missing' | 'replace-link' | 'replace-copy'
  let liveDigest: string | undefined

  if (destState.state === 'missing') {
    if (!createIfMissing) {
      return { status: 'missing' }
    }
    mode = 'missing'
  } else if (destState.stat.isSymbolicLink()) {
    if (!createIfMissing) {
      return { status: recorded ? 'user-owned' : 'skipped' }
    }
    const resolved = await realpath(dest).catch(() => null)
    if (!sameSkillPath(resolved, source, platform)) {
      return { status: recorded ? 'user-owned' : 'skipped' }
    }
    mode = 'replace-link'
  } else if (destState.stat.isDirectory()) {
    if (!recorded || !sameSkillPath(await realpath(dest).catch(() => null), dest, platform)) {
      return { status: 'user-owned' }
    }
    const current = await digestSkillTree(dest, { allowSkippedLinks: false })
    if (current.status === 'unreadable') {
      return { status: 'unreadable' }
    }
    if (current.status !== 'ok' || !matchesManagedCopyDigest(recorded, current.digest)) {
      return { status: 'user-owned' }
    }
    liveDigest = current.digest
    const sourceDigest = await digestSkillTree(source, { allowSkippedLinks: true })
    if (sourceDigest.status === 'unreadable') {
      return { status: 'unreadable' }
    }
    if (sourceDigest.status !== 'ok') {
      return { status: 'skipped' }
    }
    if (sourceDigest.digest === liveDigest) {
      if (recorded.previousDigest !== undefined || recorded.digest !== liveDigest) {
        await persistManifest({ digest: liveDigest }).catch(() => {})
      }
      return { status: 'unchanged' }
    }
    mode = 'replace-copy'
  } else {
    return { status: recorded ? 'user-owned' : 'skipped' }
  }

  const staged = skillCopyStagingPath(agentSkillsDir, entry, 'stage')
  let published = false
  try {
    const copied = await copySkillTreeContained({
      home,
      realHome,
      entry,
      source,
      destination: staged,
      platform
    })
    if (!copied) {
      return { status: 'skipped' }
    }
    const stagedResult = await digestSkillTree(staged, { allowSkippedLinks: false })
    if (stagedResult.status !== 'ok') {
      return { status: 'skipped' }
    }
    const stagedDigest = stagedResult.digest

    if (mode === 'replace-copy') {
      const previous = recorded!
      await persistManifest({ digest: stagedDigest, previousDigest: liveDigest })
      const backup = skillCopyStagingPath(agentSkillsDir, entry, 'old')
      try {
        await renameWithWindowsRetry(dest, backup)
      } catch (error) {
        await persistManifest(previous).catch(() => {})
        throw error
      }
      const displaced = await verifyPristineSkillTree(backup, previous)
      if (displaced !== 'pristine') {
        await renameWithWindowsRetry(backup, dest).catch(() => {})
        await persistManifest(displaced === 'unreadable' ? previous : null).catch(() => {})
        return { status: displaced === 'unreadable' ? 'unreadable' : 'user-owned' }
      }
      try {
        await renameWithWindowsRetry(staged, dest)
        published = true
      } catch (error) {
        await renameWithWindowsRetry(backup, dest).catch(() => {})
        await persistManifest(previous).catch(() => {})
        throw error
      }
      await persistManifest({ digest: stagedDigest }).catch(() => {})
      // Re-verify right before retirement so a late write through an open handle is never deleted.
      if ((await verifyPristineSkillTree(backup, previous)) === 'pristine') {
        await rm(backup, { recursive: true, force: true }).catch(() => {})
      }
      return { status: 'synced' }
    }

    // Write-ahead BEFORE checking and removing the link so no await separates verification from unlink.
    await persistManifest({ digest: stagedDigest })
    try {
      if (mode === 'replace-link' && !(await removeVerifiedLink(dest, source, platform))) {
        await persistManifest(recorded ?? null).catch(() => {})
        return { status: 'skipped' }
      }
      await renameWithWindowsRetry(staged, dest)
      published = true
    } catch (error) {
      await persistManifest(recorded ?? null).catch(() => {})
      throw error
    }
    return { status: 'synced' }
  } finally {
    if (!published) {
      await rm(staged, { recursive: true, force: true }).catch(() => {})
    }
  }
}

/** Removes tracked managed copies whose source skill is confirmed absent from `skills/`. Retains
 *  tracking on unreadable parents, locked folders, or failed deletes so later launches retry. */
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
  for (const [entry, record] of recorded.entries()) {
    if (activeKeys.has(normalizeSkillEntryKey(entry, platform))) {
      continue
    }
    if (!(await isSourceSkillConfirmedAbsent(realHome, entry))) {
      continue
    }
    if (!agentsDirReal) {
      if (parentState.state === 'missing') {
        recorded.delete(entry)
        changed = true
      }
      continue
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
      const current = await verifyPristineSkillTree(dest, record)
      if (current === 'unreadable') {
        continue
      }
      if (current === 'pristine') {
        const trash = skillCopyStagingPath(agentSkillsDir, entry, 'old')
        try {
          await renameWithWindowsRetry(dest, trash)
        } catch {
          continue
        }
        const displaced = await verifyPristineSkillTree(trash, record)
        if (displaced === 'pristine') {
          try {
            await rm(trash, { recursive: true, force: true })
          } catch {
            // If trash cannot be deleted (locked), put it back and keep tracking for clean retry.
            await renameWithWindowsRetry(trash, dest).catch(() => {})
            continue
          }
        } else {
          await renameWithWindowsRetry(trash, dest).catch(() => {})
          if (displaced === 'unreadable') {
            continue
          }
        }
      }
    }
    recorded.delete(entry)
    changed = true
  }
  return changed
}

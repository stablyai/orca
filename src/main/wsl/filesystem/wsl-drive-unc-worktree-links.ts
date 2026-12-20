/**
 * D1c's worktree links: WSL Git wrote a linked worktree's links as `/mnt/<x>/…`, which Git for
 * Windows (Orca's Git once converted) can't follow. The run plans each pair, only for a live drive
 * folder whose `.git` points back at its record: the worktree's `.git` becomes relative, which both
 * Gits follow, and the record names the drive path, as Git for Windows writes it. The startup
 * applies them after the profile commit, a pair at a time, never over a link that changed since.
 * Only drive-letter files are ever read or written here, never a distro share (E9).
 */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, win32 } from 'node:path'
import { toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import type {
  WslDriveUncWorktreeLink,
  WslDriveUncWorktreeLinkSide
} from '../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import type { WslWorktreeRepairBlockedRecord } from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  checkWslAuthoredWorktreeRecords,
  type WslDriveProjectRepairDeps
} from './wsl-drive-project-worktree-repair'

// Git for Windows writes drive links with forward slashes.
const gitPath = (path: string): string => path.replace(/\\/g, '/')

const isDriveLetterPath = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path)

/** `blocked`: WSL-written worktrees Git for Windows can't take over, each with why. */
export async function planWslDriveUncWorktreeLinks(
  deps: Pick<WslDriveProjectRepairDeps, 'runWindowsGit' | 'readWorktreeRecords' | 'checkFolder'>,
  repoPath: string
): Promise<{ links: WslDriveUncWorktreeLink[]; blocked: WslWorktreeRepairBlockedRecord[] }> {
  const commonDir = win32.resolve(
    repoPath,
    (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repoPath)).trim()
  )
  // Its records would be read and written through a distro share.
  if (!isDriveLetterPath(commonDir)) {
    return { links: [], blocked: [{ path: commonDir, reason: 'out-of-reach' }] }
  }
  const { reachable, blocked } = await checkWslAuthoredWorktreeRecords(deps, commonDir)
  const links: WslDriveUncWorktreeLink[] = []
  for (const { entry, link, drivePath, backlink } of reachable) {
    if (!isDriveLetterPath(entry) || !isDriveLetterPath(drivePath)) {
      blocked.push({ path: link.replace(/\/\.git$/, ''), reason: 'out-of-reach' })
      continue
    }
    links.push({
      record: { file: join(entry, 'gitdir'), from: link, to: `${gitPath(drivePath)}/.git` },
      // A relative or drive `.git` link already resolves for Git for Windows.
      worktree: toWindowsWslDrivePath(backlink)
        ? {
            file: win32.join(drivePath, '.git'),
            from: backlink,
            to: gitPath(win32.relative(drivePath, entry))
          }
        : null
    })
  }
  return { links, blocked }
}

type SideState = 'from' | 'to' | 'unusable'

async function sideState(side: WslDriveUncWorktreeLinkSide, gitFile: boolean): Promise<SideState> {
  // A share path or a relative one never reaches the disk here (E9).
  if (!isAbsolute(side.file) || /^[\\/]{2}/.test(side.file)) {
    return 'unusable'
  }
  let text: string
  try {
    text = await readFile(side.file, 'utf8')
  } catch {
    // Missing (say, a D: drive not mounted yet) or unreadable: retried at the next startup.
    return 'unusable'
  }
  const link = gitFile ? /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim() : text.trim()
  return link === side.to ? 'to' : link === side.from ? 'from' : 'unusable'
}

/** One pair: both sides rewritten, or neither. True when the pair is done. */
async function applyPair(link: WslDriveUncWorktreeLink): Promise<boolean> {
  const record = await sideState(link.record, false)
  const worktree = link.worktree ? await sideState(link.worktree, true) : 'to'
  if (record === 'unusable' || worktree === 'unusable') {
    console.warn('[wsl-drive-unc] Left a worktree link pair for a later startup:', link.record.file)
    return false
  }
  // The `.git` first: a crash between the writes leaves a relative link both Gits follow.
  if (link.worktree && worktree === 'from') {
    await writeLink(link.worktree.file, `gitdir: ${link.worktree.to}\n`)
  }
  if (record === 'from') {
    await writeLink(link.record.file, `${link.record.to}\n`)
  }
  return true
}

async function writeLink(file: string, text: string): Promise<void> {
  await writeFileDurable(durableWriteTempPath(file), file, text)
}

/** Idempotent. False while any pair is still pending, so the next startup tries it again. */
export async function applyWslDriveUncWorktreeLinks(
  links: readonly WslDriveUncWorktreeLink[]
): Promise<boolean> {
  let done = true
  for (const link of links) {
    try {
      done = (await applyPair(link)) && done
    } catch (error) {
      console.warn('[wsl-drive-unc] Could not rewrite a worktree link:', link.record.file, error)
      done = false
    }
  }
  return done
}

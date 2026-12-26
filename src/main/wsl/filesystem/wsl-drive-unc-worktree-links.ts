/**
 * The conversion's worktree links: WSL Git wrote a linked worktree's links as `/mnt/<x>/…`, which
 * Git for Windows (Orca's Git once converted) can't follow. The run plans each pair, only for a
 * live drive folder whose `.git` points back at its record: the worktree's `.git` becomes relative,
 * which both Gits follow, and the record names the drive path, as Git for Windows writes it. The
 * startup applies them after the profile commit, a pair at a time, never over a link the user
 * changed since. Only drive-letter files are ever read or written here, never a distro share.
 */
import { readFile, stat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import type {
  WslDriveUncWorktreeLink,
  WslDriveUncWorktreeLinkSide
} from '../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import type { WslWorktreeRepairBlockedRecord } from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { WorktreeLinksUnreadableError } from '../../git/worktrees/removal/worktree-prune-guard'
import {
  checkWslAuthoredWorktreeRecords,
  type WslDriveProjectRepairDeps
} from './wsl-drive-project-worktree-repair'
import { linuxPathIsWindowsDriveFolder } from './wsl-drive-unc-mounts'
import type { WindowsDriveMount } from './wsl-guest-drive-mountinfo'

// Git for Windows writes drive links with forward slashes.
const gitPath = (path: string): string => path.replace(/\\/g, '/')

const isDriveLetterPath = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path)

/** `blocked`: WSL-written worktrees Git for Windows can't take over, each with why. */
export async function planWslDriveUncWorktreeLinks(
  deps: Pick<WslDriveProjectRepairDeps, 'runWindowsGit' | 'readWorktreeRecords' | 'checkFolder'> & {
    driveRootExists?: WorktreeLinkIo['driveRootExists']
  },
  repoPath: string,
  /** The distro's mounts, when read: only on the drive's own mount does missing mean gone. */
  mounts?: readonly WindowsDriveMount[]
): Promise<{ links: WslDriveUncWorktreeLink[]; blocked: WslWorktreeRepairBlockedRecord[] }> {
  const commonDir = win32.resolve(
    repoPath,
    (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repoPath)).trim()
  )
  // Its records would be read and written through a distro share.
  if (!isDriveLetterPath(commonDir)) {
    return { links: [], blocked: [{ path: commonDir, reason: 'out-of-reach' }] }
  }
  let checked: Awaited<ReturnType<typeof checkWslAuthoredWorktreeRecords>>
  try {
    checked = await checkWslAuthoredWorktreeRecords(deps, commonDir)
  } catch (error) {
    if (getErrorCode(error) === undefined) {
      throw error
    }
    throw new WorktreeLinksUnreadableError(win32.join(commonDir, 'worktrees'), { cause: error })
  }
  const { reachable } = checked
  const blocked = await withoutInertRecords(
    checked.blocked,
    deps.driveRootExists ?? nodeWorktreeLinkIo.driveRootExists,
    mounts
  )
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

/**
 * A record whose folder is gone from a drive that is there is inert: left as is, never planned.
 * Pruning it from Windows would also prune live WSL worktrees Git for Windows can't resolve.
 */
async function withoutInertRecords(
  blocked: WslWorktreeRepairBlockedRecord[],
  driveRootExists: WorktreeLinkIo['driveRootExists'],
  mounts: readonly WindowsDriveMount[] | undefined
): Promise<WslWorktreeRepairBlockedRecord[]> {
  const kept: WslWorktreeRepairBlockedRecord[] = []
  for (const record of blocked) {
    const drivePath = record.reason === 'missing' ? toWindowsWslDrivePath(record.path) : null
    if (!drivePath) {
      kept.push(record)
    } else if (!(await driveRootExists(drivePath))) {
      kept.push({ ...record, reason: 'unreadable' })
    } else if (mounts && !linuxPathIsWindowsDriveFolder(record.path, drivePath, mounts)) {
      // Windows can't see it: in the distro this path is another mount, where it may be live.
      kept.push({ ...record, reason: 'out-of-reach' })
    }
  }
  return kept
}

/** File access for applying links; tests swap in drive paths this computer lacks. */
export type WorktreeLinkIo = {
  read: (file: string) => Promise<string>
  write: (file: string, text: string) => Promise<void>
  /** Whether the drive holding `path` is there (say, D: mounted), never a share. */
  driveRootExists: (path: string) => Promise<boolean>
}

export const nodeWorktreeLinkIo: WorktreeLinkIo = {
  read: (file) => readFile(file, 'utf8'),
  write: (file, text) => writeFileDurable(durableWriteTempPath(file), file, text),
  driveRootExists: (path) =>
    stat(win32.parse(path).root).then(
      () => true,
      () => false
    )
}

/**
 * `changed`/`gone`: the user's newer state (edited, or deleted on a drive that is there), which
 * Orca never overwrites. `pending`: a drive not there yet or a transient error; tried again later.
 */
type SideState = 'from' | 'to' | 'changed' | 'gone' | 'pending'

async function sideState(
  io: WorktreeLinkIo,
  side: WslDriveUncWorktreeLinkSide,
  gitFile: boolean
): Promise<SideState> {
  // Only drive-letter files, never a distro share.
  if (!isDriveLetterPath(side.file)) {
    return 'gone'
  }
  let text: string
  try {
    text = await io.read(side.file)
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return (await io.driveRootExists(side.file)) ? 'gone' : 'pending'
    }
    return 'pending'
  }
  const link = gitFile ? /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim() : text.trim()
  return link === side.to ? 'to' : link === side.from ? 'from' : 'changed'
}

/** `settled`: nothing to write; it already reads as planned, or the user changed or deleted it. */
type PairOutcome = 'written' | 'settled' | 'pending'

/** One pair: both sides rewritten, or neither. */
async function applyPair(io: WorktreeLinkIo, link: WslDriveUncWorktreeLink): Promise<PairOutcome> {
  const record = await sideState(io, link.record, false)
  const worktree = link.worktree ? await sideState(io, link.worktree, true) : 'to'
  if (record === 'pending' || worktree === 'pending') {
    return 'pending'
  }
  if ([record, worktree].some((state) => state === 'changed' || state === 'gone')) {
    console.warn('[wsl-drive-unc] Left a worktree link pair the user changed:', link.record.file)
    return 'settled'
  }
  // The `.git` first: a crash between the writes leaves a relative link both Gits follow.
  if (link.worktree && worktree === 'from') {
    await io.write(link.worktree.file, `gitdir: ${link.worktree.to}\n`)
  }
  if (record === 'from') {
    await io.write(link.record.file, `${link.record.to}\n`)
  }
  return record === 'from' || worktree === 'from' ? 'written' : 'settled'
}

/** Idempotent. `pending`: pairs a later startup tries again; `written`: how many it rewrote. */
export async function applyWslDriveUncWorktreeLinks(
  links: readonly WslDriveUncWorktreeLink[],
  io: WorktreeLinkIo = nodeWorktreeLinkIo
): Promise<{ written: number; pending: WslDriveUncWorktreeLink[] }> {
  const pending: WslDriveUncWorktreeLink[] = []
  let written = 0
  for (const link of links) {
    try {
      const outcome = await applyPair(io, link)
      if (outcome === 'pending') {
        pending.push(link)
      } else if (outcome === 'written') {
        written += 1
      }
    } catch (error) {
      console.warn('[wsl-drive-unc] Could not rewrite a worktree link:', link.record.file, error)
      pending.push(link)
    }
  }
  return { written, pending }
}

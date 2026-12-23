import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import {
  OPERATION_RUN_CHANGED_ERROR,
  type GitConflictOperation
} from '../../../../shared/git/status/git-status-types'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { isMissingGitAdminEntry } from '../../../../shared/git/metadata/git-common-directory'
import { resolveGitDir } from '../resolve-git-dir'

/**
 * The first rebase dir that exists. With `missingOnly`, only a dir that is missing lets the next
 * one answer; any other error is null, so a failed read can't stand in for the dir Git acts on.
 */
async function statRebaseDir(
  gitDir: string,
  missingOnly = false
): Promise<{ dir: string; info: BigIntStats } | null> {
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    try {
      return { dir, info: await stat(path.join(gitDir, dir), { bigint: true }) }
    } catch (error) {
      // Only one backend's directory exists.
      if (missingOnly && !isMissingGitAdminEntry(error)) {
        return null
      }
    }
  }
  return null
}

/** Which rebase directory exists and its inode/birth time; null when no rebase is in progress. */
export async function readRebaseDirIdentity(gitDir: string): Promise<string | null> {
  const found = await statRebaseDir(gitDir)
  // Never ctime: Git adds and removes files in this dir on every step. Birth time is 0 where
  // the filesystem lacks it, leaving the inode alone to tell runs apart.
  return found && `${found.dir}:${found.info.ino}:${found.info.birthtimeNs}`
}

/**
 * The paused rebase's run: its dir's inode and birth time. Without a birth time (0, or negative
 * where a zero FILETIME was converted) a restart can reuse the dir's inode, so head-name, which
 * Git writes once when the run starts and no step rewrites, adds its inode and times. Any failure
 * to read head-name (git am, a run being set up) is unreadable, as are whole-second times: a
 * heuristic for a clock too coarse to tell two starts apart, not a capability probe. Two runs can
 * still read alike if both inodes are reused and head-name's times repeat exactly, including
 * when further restarts during the read bring back the first dir's inode.
 */
async function readPausedRebaseIdentity(gitDir: string): Promise<string | null> {
  const found = await statRebaseDir(gitDir, true)
  if (!found) {
    return null
  }
  const { dir, info } = found
  if (info.birthtimeNs > 0n) {
    return `${dir}:${info.ino}:${info.birthtimeNs}`
  }
  try {
    const dirPath = path.join(gitDir, dir)
    const start = await stat(path.join(dirPath, 'head-name'), { bigint: true })
    if ([start.ctimeNs, start.mtimeNs].every((t) => t % NS_PER_SECOND === 0n)) {
      return null
    }
    // A restart between the two reads shows as a new dir inode; one that reuses the inode doesn't.
    if ((await stat(dirPath, { bigint: true })).ino !== info.ino) {
      return null
    }
    return `${dir}:${info.ino}:head-name:${start.ino}:${start.ctimeNs}:${start.mtimeNs}`
  } catch {
    return null
  }
}

const MARKER_FILES = {
  merge: 'MERGE_HEAD',
  'cherry-pick': 'CHERRY_PICK_HEAD',
  revert: 'REVERT_HEAD'
} as const

const NS_PER_SECOND = 1_000_000_000n

/**
 * Without a birth time and with whole-second timestamps (FAT, some network mounts), a rewritten
 * marker can repeat an earlier reading exactly, so the reading can't tell two runs apart.
 */
function isWeakReading(birthtimeNs: bigint, ...timesNs: bigint[]): boolean {
  return birthtimeNs === 0n && timesNs.every((time) => time % NS_PER_SECOND === 0n)
}

/**
 * A best-effort reading of which paused run this is. Git writes the marker (MERGE_HEAD,
 * CHERRY_PICK_HEAD, REVERT_HEAD) or rebase directory again when a run starts, so a new run at the
 * same HEAD normally reads differently. Nothing guarantees it: a filesystem can reuse an inode
 * with equal timestamps, and a chmod or touch within one run changes it (a false refusal, not an
 * unsafe abort). A weak reading counts as unreadable. Null means unreadable; callers must then
 * not bind a confirmation to it.
 */
export async function readOperationRunIdentity(
  worktreePath: string,
  operation: GitConflictOperation,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<string | null> {
  if (operation === 'unknown') {
    return null
  }
  const gitDir = await resolveGitDir(worktreePath, options)
  if (operation === 'rebase') {
    return readPausedRebaseIdentity(gitDir)
  }
  const marker = MARKER_FILES[operation]
  try {
    return markerIdentity(marker, await stat(path.join(gitDir, marker), { bigint: true }))
  } catch (error) {
    if (operation === 'merge' || !isMissingGitAdminEntry(error)) {
      return null
    }
  }
  // A sequence paused without its marker; Git writes sequencer/head once per run (save_head).
  return stat(path.join(gitDir, 'sequencer', 'head'), { bigint: true }).then(
    (info) => markerIdentity('sequencer/head', info),
    () => null
  )
}

type MarkerStat = Pick<BigIntStats, 'ino' | 'birthtimeNs' | 'ctimeNs' | 'mtimeNs'>

/** The identity of one marker file reading, or null when the reading is too weak to use. */
export function markerIdentity(marker: string, info: MarkerStat): string | null {
  if (isWeakReading(info.birthtimeNs, info.mtimeNs, info.ctimeNs)) {
    return null
  }
  return `${marker}:${info.ino}:${info.birthtimeNs}:${info.ctimeNs}:${info.mtimeNs}`
}

/**
 * Refuses an abort the user confirmed for an earlier run: the confirmation was bound to the
 * identity Source Control showed, and a different (or unreadable) one means the run changed.
 * A request without one (an older client) isn't checked.
 * Residual: Orca's locks serialize Orca's own Git work only, so a process outside Orca can still
 * swap runs between this check and Git starting the abort. That interval is usually short but
 * not bounded: routing, environment setup and subprocess admission can queue before Git starts.
 */
export async function assertOperationRunIdentity(
  worktreePath: string,
  operation: Exclude<GitConflictOperation, 'unknown'>,
  expectedRunIdentity: string | undefined,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<void> {
  if (expectedRunIdentity === undefined) {
    return
  }
  const current = await readOperationRunIdentity(worktreePath, operation, options)
  if (current !== expectedRunIdentity) {
    throw new Error(
      `${OPERATION_RUN_CHANGED_ERROR}: The ${operation} changed after Abort was chosen, so nothing was aborted.`
    )
  }
}

/**
 * Confirms a reading taken before a status snapshot is still current after it; null when it
 * changed or can't be re-read. With the first reading taken before the snapshot starts, a
 * snapshot can't pair one run's view with another run's identity, as far as readings differ.
 */
export async function readStableRunIdentity(
  earlier: string | null,
  readAgain: () => Promise<string | null>
): Promise<string | null> {
  if (earlier === null) {
    return null
  }
  const now = await readAgain().catch(() => null)
  return now === earlier ? earlier : null
}

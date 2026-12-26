import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '../../../../shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readGitAdminFile } from '../../../../shared/git/metadata/git-common-directory'
import {
  readWorktreeAdminDirectories,
  type WorktreeAdminDirectory
} from '../../../../shared/git/worktrees/git-worktree-admin'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  isWslDistroKnownUnregistered,
  readWslDistroRegistrationsShared
} from '../../../wsl/discovery/wsl-distro-registration-check'
import {
  blockedWslDistroForPath,
  wslDistroForPath,
  wslGitDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  isSparseCheckoutGitDir,
  readGitDirConfigFlag
} from '../sparse-checkout/worktree-sparse-state'
import {
  WORKTREE_LIST_TIMEOUT_MS,
  getErrorCode,
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

const RECORD_READ_CONCURRENCY = 8
const REGISTRATIONS_MAX_AGE_MS = 60_000
const MISSING_CHECKOUT_REASON = 'gitdir file points to non-existent location'
const REFTABLE_HEAD_STUB = 'refs/heads/.invalid'

type LinkedRecord = { path: string; gitDir: string; blockedIn?: string }
type ListedHead = { head: string; branch: string }
type RecordedHead = { head: string | undefined; branch: string }

// What the last real listing of this session said, so a known-missing folder doesn't reappear.
const prunableWslPathsByRepo = new Map<string, ReadonlySet<string>>()

export function rememberListedPrunableWslWorktrees(
  repoPath: string,
  listed: readonly GitWorktreeInfo[]
): void {
  const paths = listed.flatMap((worktree) =>
    worktree.prunable && wslDistroForPath(worktree.path) ? [worktree.path] : []
  )
  if (paths.length > 0) {
    prunableWslPathsByRepo.set(repoPath, new Set(paths))
  } else {
    prunableWslPathsByRepo.delete(repoPath)
  }
}

/**
 * What `git worktree list` prints, built from Git's own records, while a linked worktree's distro is
 * not known to run: Git itself looks into every linked folder. Null when Git may be asked.
 */
export async function listWorktreesFromRecordsWhileDistroStopped(
  repoPath: string,
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo[] | null> {
  // Git inside a distro can't look into another one, and its own is gated by the caller.
  if (options.wslDistro || wslGitDistroForPath(repoPath)) {
    return null
  }
  const directories = await readWorktreeAdminDirectories(repoPath, options).catch(() => null)
  const main = directories?.find((entry) => entry.isMain)
  const linked = directories && (await readLinkedRecords(directories))
  if (!main || !linked?.some((record) => record.blockedIn)) {
    return null
  }
  const listOptions = { ...options, timeout: options.timeout ?? WORKTREE_LIST_TIMEOUT_MS }
  const names = ['main-worktree', ...linked.map((record) => `worktrees/${recordId(record)}`)]
  const commits = await readHeadCommits(repoPath, names, listOptions)
  const recorded = await mapWithConcurrencyUntilFailure(
    [main, ...linked],
    RECORD_READ_CONCURRENCY,
    (entry, index) =>
      readRecordedHead(repoPath, entry.gitDir, names[index], commits[index], listOptions)
  )
  // Git prints an all-zero commit, as long as the repo's ids, for a branch without one.
  const noCommit = '0'.repeat(recorded.find(({ head }) => head)?.head?.length ?? 40)
  const heads = recorded.map(({ head = noCommit, branch }) => ({ head, branch }))
  const knownPrunable = prunableWslPathsByRepo.get(repoPath)
  const rows = await mapWithConcurrencyUntilFailure(
    linked,
    RECORD_READ_CONCURRENCY,
    (record, index) => readLinkedRow(record, heads[index + 1], knownPrunable, listOptions)
  )
  options.signal?.throwIfAborted()
  return [await readMainRow(repoPath, main, heads[0], linked, listOptions), ...rows]
}

/** For background Git that looks into every linked folder (`worktree add` and `remove` do). */
export async function findStoppedLinkedWorktreeDistro(
  repoPath: string,
  wslDistro?: string
): Promise<string | null> {
  if (process.platform !== 'win32' || wslDistro || wslGitDistroForPath(repoPath)) {
    return null
  }
  const directories = await readWorktreeAdminDirectories(repoPath, {}).catch(() => [])
  const linked = await readLinkedRecords(directories)
  return linked.find((record) => record.blockedIn)?.blockedIn ?? null
}

function recordId(record: LinkedRecord): string {
  return record.gitDir.split(/[\\/]/).at(-1) ?? ''
}

async function readLinkedRecords(
  directories: readonly WorktreeAdminDirectory[]
): Promise<LinkedRecord[]> {
  const records: LinkedRecord[] = []
  for (const { backlink, gitDir, worktreePath } of directories) {
    if (!backlink || !worktreePath) {
      continue
    }
    // Only a relative backlink (Git 2.48+) is resolved; Git lists an absolute one as written.
    const path = /^(?:[\\/]|[A-Za-z]:)/.test(backlink)
      ? backlink.replace(/\/\.git$/, '')
      : worktreePath.replaceAll('\\', '/')
    const blockedIn = await distroKeptStopped(path)
    records.push({ path, gitDir, ...(blockedIn ? { blockedIn } : {}) })
  }
  const order = (record: LinkedRecord): string => record.path.toLowerCase()
  return records.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
}

async function distroKeptStopped(path: string): Promise<string | null> {
  const blocked = await blockedWslDistroForPath(path)
  if (!blocked || blocked.state === 'offline') {
    return blocked?.distro ?? null
  }
  // Nothing can start a distro that is gone, so Git may say its folders are missing.
  const unregistered = await isWslDistroKnownUnregistered(blocked.distro, () =>
    readWslDistroRegistrationsShared(undefined, undefined, REGISTRATIONS_MAX_AGE_MS, {
      retryFailed: true
    })
  )
  return unregistered ? null : blocked.distro
}

/** Each name's HEAD commit, or undefined for a branch without one. */
async function readHeadCommits(
  repoPath: string,
  names: readonly string[],
  options: GitWorktreeExecOptions
): Promise<(string | undefined)[]> {
  const { stdout } = await gitExecFileAsync(['cat-file', '--batch-check=%(objectname)'], {
    ...gitExecOptions(repoPath, options),
    stdin: `${names.map((name) => `${name}/HEAD`).join('\n')}\n`
  })
  const lines = stdout.split(/\r?\n/)
  if (lines.length !== names.length + 1) {
    throw new Error(`Git answered ${lines.length - 1} of ${names.length} worktree heads.`)
  }
  return lines.slice(0, -1).map((line) => (isObjectId(line) ? line : undefined))
}

function isObjectId(value: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(value)
}

async function readRecordedHead(
  repoPath: string,
  gitDir: string,
  name: string,
  commit: string | undefined,
  options: GitWorktreeExecOptions
): Promise<RecordedHead> {
  const text = (await readGitAdminFile(join(gitDir, 'HEAD'), options.signal))?.trim() ?? ''
  if (!text.startsWith('ref:')) {
    // A rebase or bisect detaches HEAD, and Git lists no branch for it either.
    return { head: isObjectId(text) ? text : commit, branch: '' }
  }
  const named = text.slice('ref:'.length).trim()
  const ref =
    named === REFTABLE_HEAD_STUB ? await readReftableHeadRef(repoPath, name, options) : named
  return { head: commit, branch: ref.startsWith('refs/heads/') ? ref : '' }
}

/** Reftable keeps the real HEAD in its own tables; a detached one names no ref. */
async function readReftableHeadRef(
  repoPath: string,
  name: string,
  options: GitWorktreeExecOptions
): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['symbolic-ref', '--quiet', `${name}/HEAD`],
      gitExecOptions(repoPath, options)
    )
    return stdout.trim()
  } catch (error) {
    if (getErrorCode(error) === '1') {
      return ''
    }
    throw error
  }
}

async function readLinkedRow(
  record: LinkedRecord,
  { head, branch }: ListedHead,
  knownPrunable: ReadonlySet<string> | undefined,
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo> {
  const [lockReason, isSparse] = await Promise.all([
    readGitAdminFile(join(record.gitDir, 'locked'), options.signal),
    record.blockedIn ? isSparseCheckoutGitDir(record.gitDir) : false
  ])
  const locked = lockReason !== null
  // Git never calls a locked worktree prunable, and a folder nobody may look at keeps its last answer.
  const prunable =
    !locked &&
    (record.blockedIn
      ? knownPrunable?.has(record.path) === true
      : await isCheckoutMissing(record.path))
  return {
    path: record.path,
    head,
    branch,
    isBare: false,
    ...(isSparse ? { isSparse } : {}),
    ...(locked ? { locked } : {}),
    ...(lockReason?.trim() ? { lockReason: lockReason.trim() } : {}),
    ...(prunable ? { prunable, prunableReason: MISSING_CHECKOUT_REASON } : {}),
    ...(record.blockedIn ? { uncheckedInWslDistro: record.blockedIn } : {}),
    isMainWorktree: false
  }
}

async function isCheckoutMissing(worktreePath: string): Promise<boolean> {
  try {
    await lstat(`${worktreePath}/.git`)
    return false
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}

async function readMainRow(
  repoPath: string,
  main: WorktreeAdminDirectory,
  { head, branch }: ListedHead,
  linked: readonly LinkedRecord[],
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo> {
  const isBare = (await readGitDirConfigFlag(main.gitDir, 'core', 'bare')) === true
  const spelled = branch && !isBare ? await readCheckoutPathOfBranch(repoPath, branch, options) : ''
  const path =
    spelled && !linked.some((record) => record.path === spelled)
      ? spelled
      : main.gitDir.replaceAll('\\', '/').replace(/\/\.git$/, '')
  return {
    path,
    head: isBare ? '' : head,
    branch: isBare ? '' : branch,
    isBare,
    isMainWorktree: true
  }
}

/** Rows are keyed by path, so the main row needs Git's own spelling of it. */
async function readCheckoutPathOfBranch(
  repoPath: string,
  branch: string,
  options: GitWorktreeExecOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    ['for-each-ref', '--format=%(worktreepath)', branch],
    gitExecOptions(repoPath, options)
  )
  return stdout.replace(/\r?\n$/, '')
}

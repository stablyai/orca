import { lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { readGitAdminFile } from '#shared/git/metadata/git-common-directory'
import {
  readWorktreeAdminDirectories,
  type WorktreeAdminDirectory
} from '#shared/git/worktrees/git-worktree-admin'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { wslGitDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  isSparseCheckoutGitDir,
  readGitDirConfigFlag
} from '../sparse-checkout/worktree-sparse-state'
import { areWorktreePathsEqual } from './worktree-path-comparison'
import {
  confirmedStoppedDistro,
  distroKeptStopped,
  mayStartStoppedDistro
} from './worktree-stopped-distro'
import {
  WORKTREE_LIST_TIMEOUT_MS,
  getErrorCode,
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

const RECORD_READ_CONCURRENCY = 8
const MISSING_CHECKOUT_REASON = 'gitdir file points to non-existent location'
const REFTABLE_HEAD_STUB = 'refs/heads/.invalid'

/** `blockedIn`: what distroKeptStopped answered, when the folder must not be looked at. */
type LinkedRecord = { path: string; gitDir: string; blockedIn?: string | true }
type ListedHead = { head: string; branch: string }
type RecordedHead = { head: string | undefined; branch: string }

/** Git's worktree records can't be read, and asking Git instead could start a stopped distro. */
export class WorktreeRecordsUnreadableError extends Error {
  constructor(repoPath: string, options?: ErrorOptions) {
    super(`Could not read the Git worktree records of ${repoPath}.`, options)
    this.name = 'WorktreeRecordsUnreadableError'
  }
}

// What the last real listing of this session said, so a known-missing folder doesn't reappear.
const prunablePathsByRepo = new Map<string, ReadonlySet<string>>()

export function rememberListedPrunableWorktrees(
  repoPath: string,
  listed: readonly GitWorktreeInfo[]
): void {
  const paths = listed.flatMap((worktree) => (worktree.prunable ? [worktree.path] : []))
  if (paths.length > 0) {
    prunablePathsByRepo.set(repoPath, new Set(paths))
  } else {
    prunablePathsByRepo.delete(repoPath)
  }
}

/**
 * What `git worktree list` prints, built from Git's own records, while a linked worktree's distro is
 * not known to run: Git itself looks into every linked folder. Null when Git may be asked, which
 * needs every record read; unreadable ones throw, so callers keep the rows they last had.
 */
export async function listWorktreesFromRecordsWhileDistroStopped(
  repoPath: string,
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo[] | null> {
  // Git inside a distro can't look into another one, and its own is gated by the caller.
  if (options.wslDistro || wslGitDistroForPath(repoPath)) {
    return null
  }
  const directories = await readRecordDirectories(repoPath, options)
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
  const knownPrunable = prunablePathsByRepo.get(repoPath)
  const rows = await mapWithConcurrencyUntilFailure(
    linked,
    RECORD_READ_CONCURRENCY,
    (record, index) => readLinkedRow(record, heads[index + 1], knownPrunable, listOptions)
  )
  options.signal?.throwIfAborted()
  return [await readMainRow(repoPath, main, heads[0], linked, listOptions), ...rows]
}

/** Whether Git work that looks into every linked folder could start a distro; unreadable records count. */
export async function mayWorktreeWorkStartDistro(
  repoPath: string,
  wslDistro?: string
): Promise<false | 'stopped' | 'unconfirmed'> {
  const held = await readHeldRecords(repoPath, wslDistro)
  for (const { path } of held ?? []) {
    if (await confirmedStoppedDistro(path)) {
      return 'stopped'
    }
  }
  return held?.length === 0 ? false : 'unconfirmed'
}

/** The distro such work would start; true for one that can't be named. */
export async function distroWorktreeWorkMayStart(
  repoPath: string,
  wslDistro?: string
): Promise<string | true | null> {
  const held = await readHeldRecords(repoPath, wslDistro)
  const distros = held?.flatMap(({ blockedIn }) => blockedIn ?? []) ?? [true]
  return distros.find((distro) => distro !== true) ?? distros[0] ?? null
}

/**
 * The worktree's path as Git recorded it, else as given. Told any other spelling, Git looks into the
 * folders of the repo's other worktrees to find it, which boots a stopped WSL distro.
 */
export async function recordedWorktreePath(
  repoPath: string,
  worktreePath: string
): Promise<string> {
  if (wslGitDistroForPath(repoPath)) {
    return worktreePath
  }
  const directories = await readRecordDirectories(repoPath, {}).catch(() => null)
  const matches = (directories ?? []).flatMap((entry) => {
    const path =
      entry.backlink && entry.worktreePath && listedPath(entry.backlink, entry.worktreePath)
    return path && areWorktreePathsEqual(path, worktreePath) ? path : []
  })
  return matches.length === 1 ? matches[0] : worktreePath
}

/** The linked worktrees whose folder must not be looked at; null when the records can't be read. */
async function readHeldRecords(
  repoPath: string,
  wslDistro?: string
): Promise<LinkedRecord[] | null> {
  if (process.platform !== 'win32' || wslDistro || wslGitDistroForPath(repoPath)) {
    return []
  }
  try {
    const directories = await readRecordDirectories(repoPath, {})
    return (await readLinkedRecords(directories ?? [])).filter((record) => record.blockedIn)
  } catch {
    return null
  }
}

/** Null when the records can't be read but no distro could be started by asking Git. */
async function readRecordDirectories(
  repoPath: string,
  options: GitWorktreeExecOptions
): Promise<WorktreeAdminDirectory[] | null> {
  try {
    return await readWorktreeAdminDirectories(repoPath, options)
  } catch {
    options.signal?.throwIfAborted()
    if (!(await mayStartStoppedDistro())) {
      return null
    }
  }
  // Finds the repo around a subfolder, or fails as the listing would; it looks into no worktree.
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--git-common-dir'],
    gitExecOptions(repoPath, options)
  )
  try {
    return await readWorktreeAdminDirectories(
      resolve(repoPath, stdout.replace(/\r?\n$/, '')),
      options
    )
  } catch (error) {
    options.signal?.throwIfAborted()
    throw new WorktreeRecordsUnreadableError(repoPath, { cause: error })
  }
}

function recordId(record: LinkedRecord): string {
  return record.gitDir.split(/[\\/]/).at(-1) ?? ''
}

/** Only a relative backlink (Git 2.48+) is resolved; Git lists an absolute one as written. */
function listedPath(backlink: string, worktreePath: string): string {
  return /^(?:[\\/]|[A-Za-z]:)/.test(backlink)
    ? backlink.replace(/\/\.git$/, '')
    : worktreePath.replaceAll('\\', '/')
}

async function readLinkedRecords(
  directories: readonly WorktreeAdminDirectory[]
): Promise<LinkedRecord[]> {
  const records: LinkedRecord[] = []
  for (const { backlink, gitDir, worktreePath } of directories) {
    if (!backlink || !worktreePath) {
      continue
    }
    const path = listedPath(backlink, worktreePath)
    const blockedIn = await distroKeptStopped(path)
    records.push({ path, gitDir, ...(blockedIn ? { blockedIn } : {}) })
  }
  const order = (record: LinkedRecord): string => record.path.toLowerCase()
  return records.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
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

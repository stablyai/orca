/**
 * One worktree inside a distro: can Git for Windows make it again on the Windows drive? Reads only.
 * What the repo on the drive holds is read with Git for Windows; only the worktree's own files are
 * looked at in the distro. Anything unread blocks.
 */
import { lstat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type {
  DistroWorktreeMoveBlocker,
  DistroWorktreeMoveCheck
} from '#shared/wsl-move/distro-worktree-move-types'
import { readOperationInGitDir } from '../../../git/source-control/mutations/git-conflict-operation'
import type { WorktreeFolderCheck } from '../../../git/worktrees/removal/worktree-git-file-link'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import { findCheckoutProblem, parseIndexEntries, type IndexEntry } from './windows-checkout-fit'

export type DistroWorktreeCheckDeps = {
  runWindowsGit: WindowsGitRunner
  /** The distro's own Git in a folder as the distro names it; never starts the distro. */
  runDistroGit: (args: string[], linuxPath: string) => Promise<string>
  checkDistroFolder: (linuxPath: string) => Promise<WorktreeFolderCheck>
  /** A Linux path the distro mounts a Windows drive at, as Windows names it; null inside the distro. */
  drivePathOf: (linuxPath: string) => string | null | Promise<string | null>
  /** The Windows folder a worktree of this name would get, or why there is none. */
  pickTarget: (folderName: string) => Promise<{ path: string } | DistroWorktreeMoveBlocker>
  /** Whether this Windows account may create symlinks. */
  canCreateSymlinks: () => Promise<boolean>
}

export type DistroWorktree = {
  repoPath: string
  /** The record under the repo's `.git/worktrees`, on the Windows drive. */
  entry: string
  path: string
  /** The folders of all the repo's recorded worktrees in the distro, whoever made them. */
  recordedPaths: readonly string[]
}

const MAX_LISTED_NAMES = 200
// The repo on the drive sets core.ignorecase, which hides `A.txt` beside a tracked `a.txt`.
const BY_EXACT_NAME = ['-c', 'core.ignorecase=false']

export async function checkDistroWorktree(
  deps: DistroWorktreeCheckDeps,
  worktree: DistroWorktree
): Promise<DistroWorktreeMoveCheck> {
  const { path, entry } = worktree
  const blocked = (blocker: DistroWorktreeMoveBlocker): DistroWorktreeMoveCheck => ({
    path,
    canMove: false,
    blocker
  })
  const folder = await deps.checkDistroFolder(path)
  if (folder.state !== 'present') {
    return blocked({ kind: folder.state === 'missing' ? 'folder-missing' : 'folder-unreadable' })
  }
  if (!folder.link || !isSameFolder((await deps.drivePathOf(folder.link)) ?? folder.link, entry)) {
    return blocked({ kind: 'other-repo' })
  }
  if (await isThere(join(entry, 'locked'))) {
    return blocked({ kind: 'locked' })
  }
  const inside = worktree.recordedPaths.find((recorded) => recorded.startsWith(`${path}/`))
  if (inside) {
    return blocked({ kind: 'worktree-inside', path: inside })
  }
  const operation = (await isThere(join(entry, 'BISECT_LOG')))
    ? 'bisect'
    : await readOperationInGitDir(entry, 'throw')
  if (operation) {
    return blocked({ kind: 'operation-in-progress', operation })
  }
  const status = await deps.runDistroGit(
    [
      ...BY_EXACT_NAME,
      'status',
      '--porcelain=v2',
      '--branch',
      '--no-ahead-behind',
      '-z',
      '--untracked-files=normal'
    ],
    path
  )
  const rows = status.split('\0').filter(Boolean)
  if (rows.some((row) => !row.startsWith('# '))) {
    return blocked({ kind: 'uncommitted-changes' })
  }
  const commit = rows.find((row) => row.startsWith('# branch.oid '))?.slice('# branch.oid '.length)
  if (!commit) {
    return blocked({ kind: 'check-failed' })
  }
  if (commit === '(initial)') {
    return blocked({ kind: 'no-commit' })
  }
  const runInRecord: RecordGit = (args) =>
    deps.runWindowsGit([`--git-dir=${entry}`, ...args], worktree.repoPath)
  const headRef = (await runInRecord(['rev-parse', '--symbolic-full-name', 'HEAD'])).trim()
  const branch = headRef === 'HEAD' ? null : headRef
  if (!branch && !(await isHeldByRef(runInRecord, commit))) {
    return blocked({ kind: 'unsaved-commits' })
  }
  const index = parseIndexEntries(await runInRecord(['ls-files', '-v', '-s', '-z']))
  // In this order: offline, the answer to submodules, filters, sparse checkout and own settings is
  // `git worktree remove`, which deletes hidden changes and needs `--force` for submodules.
  const special =
    findHiddenChange(index, ({ tag }) => tag !== tag.toUpperCase()) ??
    findSubmodule(index) ??
    (await findSparseCheckout(runInRecord)) ??
    // Git still shows changes to these in a sparse checkout.
    findHiddenChange(index, ({ tag }) => tag === 'S') ??
    (await findOwnConfig(runInRecord, entry)) ??
    (await findContentFilter((args) => deps.runDistroGit(args, path))) ??
    (await findContentFilter(asWindowsWouldFilter(runInRecord, entry)))
  if (special) {
    return blocked(special)
  }
  const target = await deps.pickTarget(path.split('/').at(-1) ?? '')
  if ('kind' in target) {
    return blocked(target)
  }
  const problem = findCheckoutProblem(index, target.path, {
    longPaths: await isSet(runInRecord, 'core.longpaths'),
    // Unset, Git for Windows writes a link as a small text file.
    symlinks: (await isSet(runInRecord, 'core.symlinks')) && (await deps.canCreateSymlinks()),
    // Unset means on.
    fileModes: (await configBool(runInRecord, 'core.filemode')) !== 'false'
  })
  if (problem) {
    return blocked(problem)
  }
  const ignored = await deps.runDistroGit(
    [
      ...BY_EXACT_NAME,
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z'
    ],
    path
  )
  const names = ignored.split('\0').filter(Boolean)
  return {
    path,
    canMove: true,
    branch,
    commit,
    targetPath: target.path,
    onlyInOldFolder: { names: names.slice(0, MAX_LISTED_NAMES), total: names.length }
  }
}

type RecordGit = (args: string[]) => Promise<string>

// Windows paths compare without case or slash style.
const isSameFolder = (a: string, b: string): boolean =>
  win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase()

/** False only when nothing is there; any other error throws. */
export async function isThere(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

async function isHeldByRef(git: RecordGit, commit: string): Promise<boolean> {
  const holder = await git([
    'for-each-ref',
    '--count=1',
    '--format=%(refname)',
    `--contains=${commit}`,
    'refs/heads',
    'refs/remotes',
    'refs/tags'
  ])
  return holder.trim() !== ''
}

/** Exit 1 means "nothing found" for these commands; every other failure throws. */
async function orNothing(run: Promise<string>): Promise<string> {
  try {
    return await run
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) {
      return ''
    }
    throw error
  }
}

const configBool = async (git: RecordGit, key: string): Promise<string> =>
  (await orNothing(git(['config', '--type=bool', '--get', key]))).trim()

const isSet = async (git: RecordGit, key: string): Promise<boolean> =>
  (await configBool(git, key)) === 'true'

const findSparseCheckout = async (git: RecordGit): Promise<DistroWorktreeMoveBlocker | null> =>
  (await isSet(git, 'core.sparseCheckout')) ? { kind: 'sparse-checkout' } : null

async function findOwnConfig(
  git: RecordGit,
  entry: string
): Promise<DistroWorktreeMoveBlocker | null> {
  const file = join(entry, 'config.worktree')
  if (!(await isThere(file))) {
    return null
  }
  const keys = (await git(['config', '--file', file, '--name-only', '--list'])).split(/\r?\n/)
  // What `git sparse-checkout disable` leaves behind.
  const isLeftover = (key: string): boolean =>
    /^(core\.sparsecheckout(cone)?|index\.sparse)$/.test(key)
  return keys.some((key) => key && !isLeftover(key)) ? { kind: 'worktree-config' } : null
}

/** `S` is skip-worktree; a lower-case tag is assume-unchanged. */
function findHiddenChange(
  index: readonly IndexEntry[],
  isHidden: (entry: IndexEntry) => boolean
): DistroWorktreeMoveBlocker | null {
  const hidden = index.find(isHidden)
  return hidden ? { kind: 'hidden-changes', path: hidden.path } : null
}

const findSubmodule = (index: readonly IndexEntry[]): DistroWorktreeMoveBlocker | null =>
  index.some(({ mode }) => mode === '160000') ? { kind: 'submodules' } : null

/**
 * The tracked files' attributes as this Git reads them: `.gitattributes`, `info/attributes` and the
 * user's and the system's own files.
 */
async function findContentFilter(git: RecordGit): Promise<DistroWorktreeMoveBlocker | null> {
  const none = [':(top,exclude,attr:!filter)', ':(top,exclude,attr:-filter)']
  const filtered = (await git(['ls-files', '-z', '--', ...none])).split('\0').filter(Boolean)
  if (filtered.length === 0) {
    return null
  }
  const lfs = await git(['ls-files', '-z', '--', ':(top,attr:filter=lfs)'])
  return { kind: lfs.split('\0').length > filtered.length ? 'lfs' : 'content-filter' }
}

/** The record's folder holds no `.gitattributes`, so Git takes the ones in this worktree's index. */
const asWindowsWouldFilter =
  (git: RecordGit, entry: string): RecordGit =>
  (args) =>
    git([`--work-tree=${entry}`, '-C', entry, ...args])

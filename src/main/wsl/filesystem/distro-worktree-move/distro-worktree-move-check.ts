/**
 * One worktree inside a distro: can Git for Windows make it again on the Windows drive? Reads only.
 * What the repo on the drive holds is read with Git for Windows; only the worktree's own files are
 * looked at in the distro. Anything unread blocks.
 */
import { readFile, stat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type {
  DistroWorktreeMoveBlocker,
  DistroWorktreeMoveCheck
} from '../../../../shared/wsl-move/distro-worktree-move-types'
import { readOperationInGitDir } from '../../../git/source-control/mutations/git-conflict-operation'
import type { WorktreeFolderCheck } from '../../../git/worktrees/removal/worktree-git-file-link'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import { findCheckoutProblem, parseIndexEntries } from './windows-checkout-fit'

export type DistroWorktreeCheckDeps = {
  runWindowsGit: WindowsGitRunner
  /** The distro's own Git in a folder as the distro names it; never starts the distro. */
  runDistroGit: (args: string[], linuxPath: string) => Promise<string>
  checkDistroFolder: (linuxPath: string) => Promise<WorktreeFolderCheck>
  /** A Linux path the distro mounts a Windows drive at, as Windows names it; null inside the distro. */
  drivePathOf: (linuxPath: string) => string | null
  /** The Windows folder a worktree of this name would get, or why there is none. */
  pickTarget: (folderName: string) => Promise<{ path: string } | DistroWorktreeMoveBlocker>
  /** Whether this Windows account may create symlinks. */
  canCreateSymlinks: () => Promise<boolean>
}

/** The record under `<commonDir>/worktrees`, on the Windows drive. */
export type DistroWorktree = { repoPath: string; commonDir: string; entry: string; path: string }

const MAX_LISTED_NAMES = 200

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
  if (!folder.link || !isSameFolder(deps.drivePathOf(folder.link) ?? folder.link, entry)) {
    return blocked({ kind: 'other-repo' })
  }
  const operation = (await isThere(join(entry, 'BISECT_LOG')))
    ? 'bisect'
    : await readOperationInGitDir(entry)
  if (operation) {
    return blocked({ kind: 'operation-in-progress', operation })
  }
  const status = await deps.runDistroGit(
    ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', '-z', '--untracked-files=normal'],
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
  const special =
    (await findCheckoutConfig(runInRecord, entry)) ??
    findHiddenChange(index) ??
    (await findContentFilter(runInRecord, worktree.commonDir, commit))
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
    symlinks: (await isSet(runInRecord, 'core.symlinks')) && (await deps.canCreateSymlinks())
  })
  if (problem) {
    return blocked(problem)
  }
  const ignored = await deps.runDistroGit(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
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
    await stat(path)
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

const isSet = async (git: RecordGit, key: string): Promise<boolean> =>
  (await orNothing(git(['config', '--type=bool', '--get', key]))).trim() === 'true'

async function findCheckoutConfig(
  git: RecordGit,
  entry: string
): Promise<DistroWorktreeMoveBlocker | null> {
  if (await isSet(git, 'core.sparseCheckout')) {
    return { kind: 'sparse-checkout' }
  }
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

function findHiddenChange(
  index: ReturnType<typeof parseIndexEntries>
): DistroWorktreeMoveBlocker | null {
  // `S` is skip-worktree; a lower-case tag is assume-unchanged.
  const hidden = index.find(({ tag }) => tag === 'S' || tag !== tag.toUpperCase())
  return hidden ? { kind: 'hidden-changes', path: hidden.path } : null
}

/** Any `filter=` in the attributes counts, whether or not a file matches it. */
async function findContentFilter(
  git: RecordGit,
  commonDir: string,
  commit: string
): Promise<DistroWorktreeMoveBlocker | null> {
  const tracked = await orNothing(
    git(['grep', '-h', '-e', 'filter=', commit, '--', ':(top,glob)**/.gitattributes'])
  )
  const infoFile = join(commonDir, 'info', 'attributes')
  const local = (await isThere(infoFile)) ? await readFile(infoFile, 'utf8') : ''
  const filters = `${tracked}\n${local}`
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('#'))
    .flatMap((line) => [...line.matchAll(/\sfilter=(\S+)/g)].map((match) => match[1]))
  if (filters.length === 0) {
    return null
  }
  return { kind: filters.every((filter) => filter === 'lfs') ? 'lfs' : 'content-filter' }
}

import { readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { gitTooOldForWorktreeRepair } from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import { isForeignLink } from '../../git/worktrees/removal/worktree-prune-guard'
import { rebaseIfInside } from '../../persistence/tracking-repos/repo-relocation-session-paths'
import { runtimePathsEqual } from '../workspaces/catalog/runtime-worktree-path-identity'
import { isSameOrSymlinkRoot } from './repo-relocation-git-checks'

export function resolveWorktreeLink(base: string, link: string): string {
  const guest = parseWslUncPath(base)
  if (!link || isForeignLink(link, !!guest || process.platform !== 'win32')) {
    throw new Error(`Invalid or foreign Git worktree link at ${base}: ${link}`)
  }
  return guest
    ? toWindowsWslUncPath(posix.resolve(guest.linuxPath, link), guest.distro)
    : resolve(base, link)
}

async function readAdminLink(entry: string): Promise<string> {
  return (await readFile(join(entry, 'gitdir'), 'utf8')).trim()
}

async function adminEntries(root: string): Promise<string[]> {
  try {
    return (await readdir(root, { withFileTypes: true }))
      .filter((row) => row.isDirectory())
      .map((row) => join(root, row.name))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

// Git records physical paths even when the registered root is a now-dangling alias.
async function physicalSourceRoot(path: string, links = 0): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
  const parent = dirname(path)
  if (parent === path || links >= 40) {
    throw new Error(`Cannot resolve the previous Git checkout path: ${path}`)
  }
  const base = await physicalSourceRoot(parent, links)
  let target: string
  try {
    target = await readlink(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return join(base, basename(path))
    }
    throw error
  }
  return physicalSourceRoot(resolveWorktreeLink(base, target), links + 1)
}

export type RelocationRoots = { physicalRoot: string; moved: ReadonlyMap<string, string> }

export async function repairLinkedWorktrees(
  savedRoot: string,
  newRoot: string,
  commonDir: string
): Promise<RelocationRoots> {
  const physicalRoot = await physicalSourceRoot(savedRoot)
  const liveAlias = runtimePathsEqual(physicalRoot, newRoot)
  const oldRoot = liveAlias ? savedRoot : physicalRoot
  const entries = await adminEntries(join(commonDir, 'worktrees'))
  const moved = new Map<string, string>()
  if (!entries.length) {
    return { moved, physicalRoot: oldRoot }
  }
  const distro = (path: string) => parseWslUncPath(path)?.distro.toLowerCase()
  if (
    distro(savedRoot) !== distro(oldRoot) ||
    distro(oldRoot) !== distro(newRoot) ||
    distro(newRoot) !== distro(commonDir)
  ) {
    throw new Error('Cannot repair linked worktrees across WSL distributions.')
  }
  const repairs = new Map<string, string>()
  for (const entry of entries) {
    const oldEntry = rebaseIfInside(entry, newRoot, oldRoot)
    const link = await readAdminLink(entry)
    const original = resolveWorktreeLink(oldEntry, link)
    if (basename(original) !== '.git') {
      throw new Error(`Invalid Git worktree record: ${entry}`)
    }
    const dir = dirname(original)
    const candidate = rebaseIfInside(dir, oldRoot, newRoot)
    const aliasCandidate = rebaseIfInside(dir, savedRoot, newRoot)
    let found = false
    let missing = true
    const folders = liveAlias ? [candidate, dir] : [dir, candidate, aliasCandidate]
    for (const folder of new Set(folders)) {
      const check = await checkWorktreeFolder(folder)
      if (check.state === 'missing') {
        continue
      }
      if (check.state === 'unreadable') {
        throw new Error(`Cannot inspect Git worktree: ${folder}`)
      }
      missing = false
      if (check.state !== 'present' || !check.link) {
        continue
      }
      const back = resolveWorktreeLink(folder, check.link)
      if (
        !runtimePathsEqual(back, entry) &&
        !runtimePathsEqual(back, oldEntry) &&
        !runtimePathsEqual(back, rebaseIfInside(entry, newRoot, savedRoot))
      ) {
        continue
      }
      const current =
        runtimePathsEqual(resolveWorktreeLink(entry, link), join(folder, '.git')) &&
        (await isSameOrSymlinkRoot(back, entry))
      if (!current) {
        repairs.set(entry, folder)
      }
      // A previous attempt may already have repaired Git before the catalog was saved.
      const from = current ? rebaseIfInside(folder, newRoot, oldRoot) : dir
      if (!runtimePathsEqual(from, folder)) {
        moved.set(from, folder)
      }
      found = true
      break
    }
    if (!found && !missing) {
      throw new Error(
        `Cannot verify Git worktree backlink for ${dir}. Check ${entry} before retrying.`
      )
    }
  }
  if (repairs.size) {
    const opts = { cwd: newRoot, timeout: 10000 }
    const oldVersion = gitTooOldForWorktreeRepair(
      (await gitExecFileAsync(['--version'], opts)).stdout
    )
    if (oldVersion) {
      throw new Error(
        `Git ${oldVersion} cannot repair linked worktrees. Install Git 2.31 or newer and retry.`
      )
    }
    await gitExecFileAsync(['worktree', 'repair', '--', ...repairs.values()], opts)
    for (const [entry, folder] of repairs) {
      const check = await checkWorktreeFolder(folder)
      if (
        check.state !== 'present' ||
        !check.link ||
        !(await isSameOrSymlinkRoot(resolveWorktreeLink(folder, check.link), entry)) ||
        !runtimePathsEqual(
          resolveWorktreeLink(entry, await readAdminLink(entry)),
          join(folder, '.git')
        )
      ) {
        throw new Error(
          `Git did not repair the links between ${folder} and ${entry}. Check the worktree and retry.`
        )
      }
    }
  }
  return { moved, physicalRoot: oldRoot }
}

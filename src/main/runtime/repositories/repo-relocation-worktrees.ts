import { readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { gitTooOldForWorktreeRepair } from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import { isForeignLink } from '../../git/worktrees/removal/worktree-prune-guard'
import { rebaseIfInside } from '../../persistence/tracking-repos/repo-relocation-session-paths'
import { runtimePathsEqual } from '../workspaces/catalog/runtime-worktree-path-identity'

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

export async function repairLinkedWorktrees(
  oldRoot: string,
  newRoot: string,
  commonDir: string
): Promise<Map<string, string>> {
  const entries = await adminEntries(join(commonDir, 'worktrees'))
  const moved = new Map<string, string>()
  if (!entries.length) {
    return moved
  }
  const distro = (path: string) => parseWslUncPath(path)?.distro.toLowerCase()
  if (distro(oldRoot) !== distro(newRoot) || distro(newRoot) !== distro(commonDir)) {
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
    let found = false
    let missing = true
    for (const folder of new Set([dir, candidate])) {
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
      if (!runtimePathsEqual(back, entry) && !runtimePathsEqual(back, oldEntry)) {
        continue
      }
      const current =
        runtimePathsEqual(back, entry) &&
        runtimePathsEqual(resolveWorktreeLink(entry, link), join(folder, '.git'))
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
        !runtimePathsEqual(resolveWorktreeLink(folder, check.link), entry) ||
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
  return moved
}

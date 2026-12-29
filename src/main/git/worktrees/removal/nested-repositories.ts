import { lstat, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'

const MAX_DEPTH = 3
const MAX_CHECKED_DIRECTORIES = 5_000

/** Repositories in ignored folders with uncommitted work or commits on no remote; paths end in `/`. */
export async function findUnsavedRepositories(
  root: string,
  ignoredDirectories: readonly string[],
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  const found = await findNestedRepositories(root, ignoredDirectories, options.signal)
  // A repository Git can't read may hold work.
  const unsaved = await mapWithConcurrency(found, 4, (path) =>
    holdsUnsavedWork(join(root, path), options).catch(() => true)
  )
  return found.filter((_, index) => unsaved[index])
}

async function holdsUnsavedWork(checkout: string, options: GitRuntimeOptions): Promise<boolean> {
  const { wslDistro, signal, admissionTier = 'background' } = options
  const prints = async (...args: string[]): Promise<boolean> => {
    const execution = { cwd: checkout, wslDistro, signal, admissionTier, timeout: 8_000 }
    return (await gitExecFileAsync(args, execution)).stdout.trim() !== ''
  }
  if (
    await prints('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')
  ) {
    return true
  }
  const newest = ['rev-list', '--max-count=1']
  // A linked worktree (.git file) leaves its branches and stashes in its own repository.
  const ownsRefs = (await lstat(join(checkout, '.git'))).isDirectory()
  return (
    (ownsRefs &&
      (await prints(...newest, '--exclude=refs/tags/*', '--glob=refs/*', '--not', '--remotes'))) ||
    // Build tools check out a tag that may be on no remote branch.
    prints(...newest, 'HEAD', '--not', '--branches', '--remotes', '--tags')
  )
}

/**
 * Folders with their own `.git`, up to three levels below each ignored folder.
 * In node_modules only packages are checked, never the folders inside them.
 */
async function findNestedRepositories(
  root: string,
  ignoredDirectories: readonly string[],
  signal?: AbortSignal
): Promise<string[]> {
  const repositories: string[] = []
  let unchecked = MAX_CHECKED_DIRECTORIES
  let level = [...ignoredDirectories]
  for (let depth = 0; level.length > 0 && !signal?.aborted; depth++) {
    // Nearest folders first, so the limit only ever drops the deepest ones.
    level = level.slice(0, unchecked)
    unchecked -= level.length
    const children = await mapWithConcurrency(level, 16, async (directory) => {
      const path = join(root, directory)
      // Removal unlinks a linked folder without touching the repository behind it.
      if (signal?.aborted || (await lstat(join(path, '.')).catch(() => null))?.isSymbolicLink()) {
        return []
      }
      if (await lstat(join(path, '.git')).catch(() => null)) {
        repositories.push(directory)
        return []
      }
      const isInsidePackage =
        /(^|\/)node_modules\/./.test(directory) && !basename(directory).startsWith('@')
      const entries =
        depth === MAX_DEPTH || isInsidePackage
          ? []
          : await readdir(path, { withFileTypes: true }).catch(() => [])
      return entries.flatMap((entry) => (entry.isDirectory() ? [`${directory}${entry.name}/`] : []))
    })
    level = children.flat()
  }
  return repositories
}

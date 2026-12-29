import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  forEachWithConcurrency,
  mapWithConcurrency
} from '#shared/concurrency/map-with-concurrency'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { readSubmoduleRepository } from './worktree-submodule-repositories'

export const NESTED_CHECK_TIME_MS = 5_000
const MAX_DEPTH = 3
const MAX_CHECKED_DIRECTORIES = 5_000
// The explicit directory keeps Git from answering for the workspace around a broken `.git`.
const GIT_ARGS =
  '-c core.fsmonitor=false -c core.hooksPath=/dev/null --git-dir=.git --work-tree=.'.split(' ')

type NestedCheckOptions = GitRuntimeOptions & { signal: AbortSignal }

/**
 * Repositories in ignored folders with uncommitted work or commits on no remote; paths end in `/`.
 * Returns what it found so far when `signal` ends the search.
 */
export async function findUnsavedRepositories(
  root: string,
  ignoredDirectories: readonly string[],
  options: NestedCheckOptions,
  stopAtFirst = false
): Promise<string[]> {
  const { signal } = options
  const unsaved: string[] = []
  const search = async (): Promise<void> => {
    const found = await findNestedRepositories(root, ignoredDirectories, signal)
    await forEachWithConcurrency(found, 4, async (path) => {
      signal.throwIfAborted()
      if (stopAtFirst && unsaved.length > 0) {
        return
      }
      // A repository Git can't read may hold work; one the deadline cut off is not a hit.
      if (await holdsUnsavedWork(root, path, options).catch(() => !signal.aborted)) {
        unsaved.push(path)
      }
    })
  }
  await waitForPromiseWithSignal(search(), signal).catch(() => {})
  return [...unsaved]
}

async function holdsUnsavedWork(
  root: string,
  path: string,
  { wslDistro, signal, admissionTier = 'background' }: NestedCheckOptions
): Promise<boolean> {
  const cwd = join(root, path)
  const execution = { cwd, wslDistro, signal, admissionTier, env: offlineGitEnv() }
  const prints = async (...args: string[]): Promise<boolean> =>
    (await gitExecFileAsync([...GIT_ARGS, ...args], execution)).stdout.trim() !== ''
  const status = ['status', '--porcelain', '--untracked-files=normal', '--no-renames']
  if (await prints(...status, '--ignore-submodules=none')) {
    return true
  }
  signal.throwIfAborted()
  const newest = ['rev-list', '--ignore-missing', '--max-count=1']
  // Tools that pin a commit leave it only in FETCH_HEAD.
  const fetched = ['--remotes', '--glob=refs/prefetch/*', 'FETCH_HEAD']
  // A linked worktree leaves its branches and stashes in a repository that stays.
  const repository = await readSubmoduleRepository(cwd, wslDistro)
  signal.throwIfAborted()
  const ownsRefs = repository !== null && isPathInsideOrEqual(await realpath(root), repository)
  signal.throwIfAborted()
  return (
    (ownsRefs &&
      (await prints(...newest, '--exclude=refs/tags/*', '--glob=refs/*', '--not', ...fetched))) ||
    // Build tools check out a tag that may be on no remote branch.
    prints(...newest, 'HEAD', '--not', '--branches', '--tags', ...fetched)
  )
}

/** Up to three levels below each ignored folder; in node_modules only the packages themselves. */
async function findNestedRepositories(
  root: string,
  ignoredDirectories: readonly string[],
  signal: AbortSignal
): Promise<string[]> {
  const repositories: string[] = []
  let unchecked = MAX_CHECKED_DIRECTORIES
  let level = [...ignoredDirectories]
  for (let depth = 0; level.length > 0; depth++) {
    level = level.slice(0, unchecked)
    unchecked -= level.length
    const children = await mapWithConcurrency(level, 16, async (directory) => {
      signal.throwIfAborted()
      const path = join(root, directory, '.')
      // Removal unlinks a linked folder without touching the repository behind it.
      if ((await lstat(path).catch(() => null))?.isSymbolicLink()) {
        return []
      }
      signal.throwIfAborted()
      const marker = await lstat(join(path, '.git')).catch(() => null)
      signal.throwIfAborted()
      if (marker) {
        repositories.push(directory)
        return []
      }
      const isPackage = /(^|\/)node_modules\/./.test(directory) && !basename(path).startsWith('@')
      if (depth === MAX_DEPTH || isPackage) {
        return []
      }
      const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
      return entries
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => `${directory}${name}/`)
    })
    level = children.flat()
  }
  return repositories
}

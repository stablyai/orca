import { checkIgnoredPaths } from '../source-control/ignores/check-ignored-paths'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'
import { getRemoteFetchRefspecs } from '../refs/fork-remotes/fork-remote-refspec'

const LS_FILES_PATHSPEC_BATCH = 100
const FALSE_CONFIG_VALUES = new Set(['', 'false', 'no', 'off', '0'])

type Git = (args: string[]) => Promise<{ stdout: string }>

type IncomingEntry = { path: string; isSubmodule: boolean }

function splitPaths(stdout: string): string[] {
  return stdout.split('\0').filter(Boolean)
}

/** `--raw -z` alternates `:<old mode> <new mode> <old id> <new id> <status>` with the path. */
function parseRawDiff(stdout: string): IncomingEntry[] {
  const fields = splitPaths(stdout)
  const entries: IncomingEntry[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    entries.push({ path: fields[i + 1], isSubmodule: fields[i].split(' ')[1] === '160000' })
  }
  return entries
}

/** `git config --get` prints the same for a valueless `rebase` (true) and `rebase =` (false), so read the -z listing. */
async function readConfigValues(git: Git, keys: string[]): Promise<Map<string, string | null>> {
  const values = new Map<string, string | null>()
  try {
    for (const entry of splitPaths((await git(['config', '--list', '-z'])).stdout)) {
      const newline = entry.indexOf('\n')
      const key = newline === -1 ? entry : entry.slice(0, newline)
      if (keys.includes(key)) {
        values.set(key, newline === -1 ? null : entry.slice(newline + 1).toLowerCase())
      }
    }
  } catch {
    return new Map()
  }
  return values
}

/** A merge keeps a file the local branch deleted; a rebase replays onto the upstream first and loses it. */
async function pullRebases(git: Git): Promise<boolean> {
  const branch = await git(['symbolic-ref', '-q', 'HEAD']).then(
    // Not --short: it prints `heads/main` when a tag is named `main` too.
    ({ stdout }) => stdout.trim().replace(/^refs\/heads\//, ''),
    () => ''
  )
  const branchKey = `branch.${branch}.rebase`
  const values = await readConfigValues(git, branch ? [branchKey, 'pull.rebase'] : ['pull.rebase'])
  const key = values.has(branchKey) ? branchKey : 'pull.rebase'
  const value = values.get(key)
  return value === undefined ? false : value === null || !FALSE_CONFIG_VALUES.has(value)
}

function parentPaths(paths: string[]): Set<string> {
  const parents = new Set<string>()
  for (const path of paths) {
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      parents.add(path.slice(0, slash))
    }
  }
  return parents
}

async function listIgnoredFiles(
  git: Git,
  paths: string[],
  ...extraArgs: string[]
): Promise<string[]> {
  const found: string[] = []
  for (let i = 0; i < paths.length; i += LS_FILES_PATHSPEC_BATCH) {
    const { stdout } = await git([
      '--literal-pathspecs',
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      ...extraArgs,
      '--',
      ...paths.slice(i, i + LS_FILES_PATHSPEC_BATCH)
    ])
    found.push(...splitPaths(stdout))
  }
  return found
}

/** Incoming files that sit on an ignored local file; `git merge` and `git rebase` replace those silently. */
async function readIgnoredFilesInTheWay(
  worktreePath: string,
  [remote, branch]: string[],
  options: GitRuntimeOptions
): Promise<string[]> {
  const git: Git = (args) => gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  const incomingTarget = remote ? await trackingRef(git, remote, branch) : '@{upstream}'
  const diffEntries = async (range: string[], filter: string): Promise<IncomingEntry[]> =>
    parseRawDiff(
      (
        await git([
          'diff',
          '--raw',
          '-z',
          `--diff-filter=${filter}`,
          '--no-renames',
          '--no-ext-diff',
          // Why: diff.ignoreSubmodules=all would hide an incoming submodule that replaces an ignored file.
          '--ignore-submodules=none',
          ...range,
          '--'
        ])
      ).stdout
    )
  let added = await diffEntries(['HEAD', incomingTarget], 'A')
  if (added.length > 0 && !(await pullRebases(git))) {
    // Merging leaves alone a path the local branch deleted and upstream did not touch since the fork point.
    const changedUpstream = new Set(
      (await diffEntries([`HEAD...${incomingTarget}`], 'AMT')).map(({ path }) => path)
    )
    added = added.filter(({ path }) => changedUpstream.has(path))
  }
  const files = added.filter((entry) => !entry.isSubmodule).map(({ path }) => path)
  // check-ignore rejects the whole batch for one path beyond a symlink, so then look at every path's parents.
  const ignored = await checkIgnoredPaths(worktreePath, files, options).catch(() => files)
  // Git puts a submodule into an existing folder and keeps that folder's files, so only a file there is in the way.
  const submodules = added.filter((entry) => entry.isSubmodule).map(({ path }) => path)
  const folders = new Set([...parentPaths([...ignored, ...submodules]), ...submodules])
  const blockingFiles = (await listIgnoredFiles(git, [...folders], '--directory')).filter((path) =>
    folders.has(path)
  )
  return [...new Set([...(await listIgnoredFiles(git, files)), ...blockingFiles])]
}

/** Where fetching `branch` from `remote` stores it; a custom fetch refspec can name another ref. */
async function trackingRef(git: Git, remote: string, branch: string): Promise<string> {
  const source = `refs/heads/${branch}`
  for (const refspec of await getRemoteFetchRefspecs(git, '', remote)) {
    const [from, to] = refspec.replace(/^\+/, '').split(':')
    const [prefix, suffix] = from.split('*')
    if (to && from === source) {
      return to
    }
    if (to && suffix !== undefined && source.startsWith(prefix) && source.endsWith(suffix)) {
      return to.replace('*', () => source.slice(prefix.length, source.length - suffix.length))
    }
  }
  return `refs/remotes/${remote}/${branch}`
}

/**
 * `git pull` has no `--no-overwrite-ignore`, so refuse when the commits already fetched for this branch
 * track a path where the user keeps an ignored file (a local `.env`). No fetch here: Source Control shows
 * Pull only for commits it has fetched, and an extra round trip would slow every pull.
 */
export async function refusePullOverIgnoredFiles(
  worktreePath: string,
  remoteArgs: string[],
  options: GitRuntimeOptions
): Promise<void> {
  let inTheWay: string[]
  try {
    inTheWay = await readIgnoredFilesInTheWay(worktreePath, remoteArgs, options)
  } catch {
    // No upstream, unborn HEAD, missing tracking ref or a probe failure: the pull itself reports those.
    return
  }
  if (inTheWay.length > 0) {
    const files =
      inTheWay.length === 1 ? inTheWay[0] : `${inTheWay[0]} and ${inTheWay.length - 1} more`
    throw new Error(
      `Pull would overwrite untracked files (${files}). Move, remove, or add them before pulling.`
    )
  }
}

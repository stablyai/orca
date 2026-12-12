import { checkIgnoredPaths } from '../source-control/ignores/check-ignored-paths'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'

const LS_FILES_PATHSPEC_BATCH = 100
const FALSE_CONFIG_VALUES = new Set(['', 'false', 'no', 'off', '0'])

type Git = (args: string[]) => Promise<{ stdout: string }>

function splitPaths(stdout: string): string[] {
  return stdout.split('\0').filter(Boolean)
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
  const branch = await git(['symbolic-ref', '-q', '--short', 'HEAD']).then(
    ({ stdout }) => stdout.trim(),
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
  incomingTarget: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  const git: Git = (args) => gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  const diffNames = async (range: string[], filter: string): Promise<string[]> =>
    splitPaths(
      (
        await git([
          'diff',
          '--name-only',
          '-z',
          `--diff-filter=${filter}`,
          '--no-renames',
          '--no-ext-diff',
          ...range,
          '--'
        ])
      ).stdout
    )
  let added = await diffNames(['HEAD', incomingTarget], 'A')
  if (added.length > 0 && !(await pullRebases(git))) {
    // Merging leaves alone a path the local branch deleted and upstream did not touch since the fork point.
    const changedUpstream = new Set(await diffNames([`HEAD...${incomingTarget}`], 'AMT'))
    added = added.filter((path) => changedUpstream.has(path))
  }
  const ignored = await checkIgnoredPaths(worktreePath, added, options)
  const folders = parentPaths(ignored)
  const blockingFiles = (await listIgnoredFiles(git, [...folders], '--directory')).filter((path) =>
    folders.has(path)
  )
  return [...new Set([...(await listIgnoredFiles(git, added)), ...blockingFiles])]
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
  const [remote, branch] = remoteArgs
  const incomingTarget = remote ? `refs/remotes/${remote}/${branch}` : '@{upstream}'
  let inTheWay: string[]
  try {
    inTheWay = await readIgnoredFilesInTheWay(worktreePath, incomingTarget, options)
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

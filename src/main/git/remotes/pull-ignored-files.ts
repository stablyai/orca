import { checkIgnoredPaths } from '../source-control/ignores/check-ignored-paths'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'

const LS_FILES_PATHSPEC_BATCH = 100

/** Incoming files that sit on an ignored local file; `git merge` and `git rebase` replace those silently. */
async function readIgnoredFilesInTheWay(
  worktreePath: string,
  incomingTarget: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  const git = (args: string[]) =>
    gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  const { stdout: added } = await git([
    'diff-tree',
    '-r',
    '-z',
    '--name-only',
    '--diff-filter=A',
    '--no-renames',
    'HEAD',
    incomingTarget
  ])
  const ignored = await checkIgnoredPaths(worktreePath, added.split('\0').filter(Boolean), options)
  const existing: string[] = []
  for (let i = 0; i < ignored.length; i += LS_FILES_PATHSPEC_BATCH) {
    const { stdout } = await git([
      '--literal-pathspecs',
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--',
      ...ignored.slice(i, i + LS_FILES_PATHSPEC_BATCH)
    ])
    existing.push(...stdout.split('\0').filter(Boolean))
  }
  return existing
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

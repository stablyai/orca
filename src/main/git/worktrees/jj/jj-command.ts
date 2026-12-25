import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { execFileCapture } from '../../command-runner/process-capture/exec-file-capture'
import { isMissingCommandBinaryError } from '../../command-runner/process-capture/exec-error'
import { gitExecOptions, type GitWorktreeExecOptions } from '../worktree-operation-options'

const JJ_TIMEOUT_MS = 30_000
// Pager and color otherwise follow the user's jj config.
const JJ_OUTPUT_ARGS = ['--no-pager', '--color=never']
// First jj release that can both back a workspace with a Git worktree and list missing workspace roots.
const MIN_JJ_VERSION = [0, 48] as const
// jj sets extensions.relativeWorktrees, which older Git refuses to open.
const MIN_GIT_VERSION = [2, 48] as const

export async function runJj(
  workspacePath: string,
  args: string[],
  options: { timeout?: number; signal?: AbortSignal } = {}
): Promise<string> {
  const { stdout } = await execFileCapture(
    'jj',
    [...JJ_OUTPUT_ARGS, '-R', workspacePath, ...args],
    {
      cwd: workspacePath,
      encoding: 'utf-8',
      timeout: options.timeout ?? JJ_TIMEOUT_MS,
      ...(options.signal ? { signal: options.signal } : {})
    }
  )
  return String(stdout)
}

/** A `.jj` beside Orca's `.git`. WSL checkouts stay on plain Git: the host's jj cannot serve them. */
export async function isColocatedJjRepo(
  repoPath: string,
  options: Pick<GitWorktreeExecOptions, 'wslDistro'> = {}
): Promise<boolean> {
  if (wslDistroForCommand(repoPath, options.wslDistro)) {
    return false
  }
  try {
    return (await stat(join(repoPath, '.jj'))).isDirectory()
  } catch {
    return false
  }
}

/** Added jj workspaces hold a pointer file at `.jj/repo`; the primary one holds the store directory. */
export async function isAddedJjWorkspace(
  workspacePath: string,
  options: Pick<GitWorktreeExecOptions, 'wslDistro'> = {}
): Promise<boolean> {
  if (wslDistroForCommand(workspacePath, options.wslDistro)) {
    return false
  }
  try {
    return (await stat(join(workspacePath, '.jj', 'repo'))).isFile()
  } catch {
    return false
  }
}

export function meetsMinimumVersion(
  output: string,
  tool: 'jj' | 'git version',
  [minMajor, minMinor]: readonly [number, number]
): boolean {
  const match = new RegExp(`^${tool} (\\d+)\\.(\\d+)`).exec(output)
  if (!match) {
    return false
  }
  const major = Number(match[1])
  return major > minMajor || (major === minMajor && Number(match[2]) >= minMinor)
}

/** False keeps the plain Git worktree path, so a missing or old jj never blocks workspace creation. */
export async function supportsJjWorkspaces(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  if (!(await isColocatedJjRepo(repoPath, options))) {
    return false
  }
  try {
    const [jj, git] = await Promise.all([
      runJj(repoPath, ['--version'], options.signal ? { signal: options.signal } : {}),
      gitExecFileAsync(['--version'], gitExecOptions(repoPath, options))
    ])
    const supported =
      meetsMinimumVersion(jj, 'jj', MIN_JJ_VERSION) &&
      meetsMinimumVersion(git.stdout, 'git version', MIN_GIT_VERSION)
    if (!supported) {
      console.warn(
        `[jj] Using a plain Git worktree: jj workspaces need jj ${MIN_JJ_VERSION.join('.')}+ and Git ${MIN_GIT_VERSION.join('.')}+ (found ${jj.trim()}, ${git.stdout.trim()})`
      )
    }
    return supported
  } catch (error) {
    options.signal?.throwIfAborted()
    if (!isMissingCommandBinaryError(error)) {
      console.warn('[jj] Using a plain Git worktree: could not read tool versions', error)
    }
    return false
  }
}

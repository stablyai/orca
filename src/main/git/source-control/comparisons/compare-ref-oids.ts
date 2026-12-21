import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

export async function resolveCompareRef(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(['branch', '--show-current'], {
      ...gitOptionsForWorktree(worktreePath, options)
    })
    const branch = stdout.trim()
    return branch || 'HEAD'
  } catch {
    return 'HEAD'
  }
}

export async function resolveRefOid(
  worktreePath: string,
  ref: string,
  options: GitRuntimeOptions = {}
): Promise<string> {
  if (!ref || ref.startsWith('-')) {
    throw new Error(`Invalid Git ref: ${ref}`)
  }
  // --quiet makes a missing ref exit 1, distinct from git's own failures (exit 128).
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--verify', '--quiet', '--end-of-options', ref],
    gitOptionsForWorktree(worktreePath, options)
  )
  return stdout.trim()
}

export async function resolveMergeBase(
  worktreePath: string,
  baseOid: string,
  headOid: string,
  options: GitRuntimeOptions = {}
): Promise<string> {
  const { stdout } = await gitExecFileAsync(['merge-base', baseOid, headOid], {
    ...gitOptionsForWorktree(worktreePath, options)
  })
  return stdout.trim()
}

// One symmetric rev-list walk counts both directions, including rebased branches.
export async function countCompareDivergence(
  worktreePath: string,
  baseOid: string,
  headOid: string,
  options: GitRuntimeOptions = {}
): Promise<{ ahead: number; behind: number }> {
  const { stdout } = await gitExecFileAsync(
    ['rev-list', '--left-right', '--count', `${baseOid}...${headOid}`],
    { ...gitOptionsForWorktree(worktreePath, options) }
  )
  const [behind = '', ahead = ''] = stdout.trim().split(/\s+/)
  return {
    ahead: Number.parseInt(ahead, 10) || 0,
    behind: Number.parseInt(behind, 10) || 0
  }
}

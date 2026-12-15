import type {
  GitExecOptionsForWorktree,
  GitWorktreeExecOptions
} from '../worktree-operation-options'
import { gitExecOptions } from '../worktree-operation-options'

export function gitCleanupOptions(
  cwd: string,
  options: GitWorktreeExecOptions
): GitExecOptionsForWorktree {
  return gitExecOptions(cwd, { ...options, signal: undefined })
}

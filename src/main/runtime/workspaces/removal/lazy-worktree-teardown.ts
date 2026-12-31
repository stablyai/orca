import type {
  killAllProcessesForWorktree as killAllProcessesForWorktreeImpl,
  WorktreeTeardownRuntime
} from './worktree-teardown'

export type { WorktreeTeardownRuntime }

export async function killAllProcessesForWorktree(
  ...args: Parameters<typeof killAllProcessesForWorktreeImpl>
): ReturnType<typeof killAllProcessesForWorktreeImpl> {
  const mod = await import('./worktree-teardown')
  return mod.killAllProcessesForWorktree(...args)
}

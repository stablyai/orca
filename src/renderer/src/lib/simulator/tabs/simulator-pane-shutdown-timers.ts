// Kept apart from the scheduler so ownership release can cancel without loading emulator code.
export const pendingShutdownTimersByWorktree = new Map<string, ReturnType<typeof setTimeout>>()

export function cancelPendingSimulatorPaneShutdown(worktreeId: string): void {
  const timer = pendingShutdownTimersByWorktree.get(worktreeId)
  if (!timer) {
    return
  }
  clearTimeout(timer)
  pendingShutdownTimersByWorktree.delete(worktreeId)
}

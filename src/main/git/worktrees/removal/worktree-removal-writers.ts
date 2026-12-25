import type { RemoveWorktreeOptions } from '../worktree-operation-options'

export function trackRemovalWriters(options: RemoveWorktreeOptions): {
  writers: Promise<void>[]
  options: RemoveWorktreeOptions
} {
  const writers: Promise<void>[] = []
  const observe = options.observeChildTermination
  // uv_spawn can block even for async Git; keep native process creation off Electron's UI loop.
  const workerOptions: RemoveWorktreeOptions = {
    ...(process.platform === 'darwin' ? { ...options, spawnOnWorkerThread: true } : options),
    observeChildTermination: (terminated, writes) => {
      observe?.(terminated, writes)
      if (writes) {
        writers.push(terminated)
      }
    }
  }
  return { writers, options: workerOptions }
}

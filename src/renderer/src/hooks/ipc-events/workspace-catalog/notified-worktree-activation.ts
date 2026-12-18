import { beginNotifiedNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import { useAppStore } from '@/store/index'
import type { WorktreeEventRuntime } from './worktree-event-runtime'

export function createNotifiedWorktreeActivator(
  isRuntimeEnvironmentActive: () => boolean,
  isDisposed: () => boolean
): WorktreeEventRuntime['activateNotifiedWorktree'] {
  return async (
    { repoId, worktreeId, setup, startup, defaultTabs, providesInitialSurface },
    options
  ): Promise<void> => {
    const current = () =>
      !isDisposed() && !options.target?.signal?.aborted && options.isCurrent?.() !== false
    if (!current()) {
      return
    }
    if (!options.allowRuntimeEnvironment && isRuntimeEnvironmentActive()) {
      // Local CLI IDs activate locally; remote stream activation follows its separate host route.
      return
    }
    const executionHostId = options.executionHostId ?? 'local'
    const capture = () =>
      workspaceRevealTarget(
        useAppStore.getState,
        { worktreeId, executionHostId },
        options.target?.signal
      )
    const initial = options.target ?? capture()
    if (initial.known && !initial.isLive()) {
      return
    }
    const { isCurrent, settle } = beginNotifiedNavigation(current)
    try {
      // Discovery may supply the first publisher. Pin it before waiting on the activation chunk.
      let discovered: ReturnType<typeof workspaceRevealTarget> | undefined
      const isEligible = () => isCurrent() && discovered?.known === true && discovered.isLive()
      const loading = loadWorktreeActivation(isEligible).catch((error: unknown) => {
        if (discovered) {
          throw error
        }
        return null
      })
      const [loaded, target] = await Promise.all([
        loading,
        useAppStore
          .getState()
          .fetchWorktrees(repoId, options.executionHostId ? { executionHostId } : undefined)
          .then(() => {
            discovered = initial.known ? initial : capture()
            return discovered
          })
      ])
      if (!isEligible()) {
        return
      }
      const { activateAndRevealWorktree } = loaded ?? (await loadWorktreeActivation(isEligible))
      if (!isEligible()) {
        return
      }
      // Canonical activation records CLI switches in back/forward history.
      const activated = activateAndRevealWorktree(worktreeId, {
        ...(setup ? { setup } : {}),
        ...(startup ? { startup } : {}),
        ...(defaultTabs ? { defaultTabs } : {}),
        ...(providesInitialSurface ? { providesInitialSurface } : {}),
        ...(!initial.known ? { sidebarRevealBehavior: 'auto' } : {}),
        // Do not echo runtime-stream activation back to its host or selection can loop.
        notifyHostRuntime: false,
        executionHostId: target.executionHostId,
        ...(options.fromOwnerRouting ? { fromOwnerRouting: true } : {})
      })
      if (activated !== false) {
        options.onActivated?.(target)
      }
    } finally {
      settle()
    }
  }
}

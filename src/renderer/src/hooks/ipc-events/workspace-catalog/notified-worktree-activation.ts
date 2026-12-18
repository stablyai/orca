import { beginNotifiedNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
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
    if (isDisposed() || options.isCurrent?.() === false) {
      return
    }
    if (!options.allowRuntimeEnvironment && isRuntimeEnvironmentActive()) {
      // Local CLI IDs activate locally; remote stream activation follows its separate host route.
      return
    }
    const { isCurrent, settle } = beginNotifiedNavigation(
      () => !isDisposed() && options.isCurrent?.() !== false
    )
    try {
      const existedBeforeFetch = Boolean(
        useAppStore.getState().getKnownWorktreeById(worktreeId, options.executionHostId)
      )
      // Why: fetch first so activation can resolve the CLI-created worktree; it arrived from main, not yet in renderer state.
      const [{ activateAndRevealWorktree }] = await Promise.all([
        loadWorktreeActivation(isCurrent),
        options.executionHostId
          ? useAppStore
              .getState()
              .fetchWorktrees(repoId, { executionHostId: options.executionHostId })
          : useAppStore.getState().fetchWorktrees(repoId)
      ])
      // A connection or bridge replacement during discovery revokes this navigation.
      if (!isCurrent()) {
        return
      }
      const existsAfterFetch = Boolean(
        useAppStore.getState().getKnownWorktreeById(worktreeId, options.executionHostId)
      )
      if (options.executionHostId && !existsAfterFetch) {
        return
      }
      // Canonical activation records CLI switches in back/forward history.
      const activated = activateAndRevealWorktree(worktreeId, {
        ...(setup ? { setup } : {}),
        ...(startup ? { startup } : {}),
        ...(defaultTabs ? { defaultTabs } : {}),
        ...(providesInitialSurface ? { providesInitialSurface } : {}),
        ...(!existedBeforeFetch && existsAfterFetch ? { sidebarRevealBehavior: 'auto' } : {}),
        // Do not echo runtime-stream activation back to its host or selection can loop.
        notifyHostRuntime: false,
        ...(options.executionHostId ? { executionHostId: options.executionHostId } : {}),
        ...(options.fromOwnerRouting ? { fromOwnerRouting: true } : {})
      })
      if (activated !== false) {
        options.onActivated?.()
      }
    } finally {
      settle()
    }
  }
}

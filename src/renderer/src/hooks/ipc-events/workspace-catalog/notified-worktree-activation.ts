import { beginNotifiedNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { canActivateWorktree } from '@/lib/workspace/activation/workspace-navigation-target'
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
      const executionHostId = options.executionHostId ?? 'local'
      const isEligible = () => {
        if (!isCurrent()) {
          return false
        }
        const state = useAppStore.getState()
        const row = state.getKnownWorktreeById(worktreeId, executionHostId)
        return !!row && canActivateWorktree(state, row)
      }
      const state = useAppStore.getState()
      const existedBeforeFetch = !!state.getKnownWorktreeById(worktreeId, executionHostId)
      // Overlap loading with discovery. Only a discovered, still eligible owner may request recovery.
      let discovered = false
      const loading = loadWorktreeActivation(() => discovered && isEligible()).catch(
        (error: unknown) => {
          if (discovered) {
            throw error
          }
          return null
        }
      )
      const [loaded] = await Promise.all([
        loading,
        state
          .fetchWorktrees(repoId, options.executionHostId ? { executionHostId } : undefined)
          .then(() => {
            discovered = true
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
        ...(!existedBeforeFetch ? { sidebarRevealBehavior: 'auto' } : {}),
        // Do not echo runtime-stream activation back to its host or selection can loop.
        notifyHostRuntime: false,
        executionHostId,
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

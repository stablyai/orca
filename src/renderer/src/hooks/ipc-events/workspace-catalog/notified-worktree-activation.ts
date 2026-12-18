import { beginNotifiedNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import type { WorktreeEventRuntime } from './worktree-event-runtime'

export function createNotifiedWorktreeActivator(
  isRuntimeEnvironmentActive: () => boolean,
  lifetime: AbortSignal | (() => boolean)
): WorktreeEventRuntime['activateNotifiedWorktree'] {
  const disposed = typeof lifetime === 'function' ? lifetime : () => lifetime.aborted
  const signal = typeof lifetime === 'function' ? undefined : lifetime
  return async (
    { repoId, worktreeId, setup, startup, defaultTabs, providesInitialSurface },
    options
  ): Promise<void> => {
    const current = () =>
      !disposed() && !options.target?.signal?.aborted && options.isCurrent?.() !== false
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
    const { isCurrent, settle, settled } = beginNotifiedNavigation(current)
    const cancellation =
      signal && initial.signal
        ? AbortSignal.any([signal, initial.signal])
        : (signal ?? initial.signal)
    let discovered = initial.known ? initial : undefined
    const isEligible = () => isCurrent() && discovered?.isLive() === true
    let unsubscribe: (() => void) | undefined
    const stopDiscovery = () => {
      unsubscribe?.()
      unsubscribe = undefined
      cancellation?.removeEventListener('abort', stopDiscovery)
    }
    try {
      if (!discovered) {
        // A listing can publish long before its lineage refresh settles.
        unsubscribe = subscribeAppStoreKeys(
          ['worktreesByRepo', 'detectedWorktreesByRepo', 'repos', 'deleteStateByWorktreeId'],
          () => {
            if (!isCurrent()) {
              stopDiscovery()
              return
            }
            const candidate = capture()
            if (candidate.known && candidate.isLive()) {
              discovered = candidate
              stopDiscovery()
            }
          }
        )
        cancellation?.addEventListener('abort', stopDiscovery, { once: true })
        void settled.then(stopDiscovery)
      }
      const loading = loadWorktreeActivation(isEligible).catch((error: unknown) => {
        if (discovered) {
          throw error
        }
        return null
      })
      const [loaded] = await Promise.all([
        loading,
        useAppStore
          .getState()
          .fetchWorktrees(repoId, options.executionHostId ? { executionHostId } : undefined)
          .finally(stopDiscovery)
      ])
      const target = discovered
      if (!target || !isEligible()) {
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
      stopDiscovery()
      settle()
    }
  }
}

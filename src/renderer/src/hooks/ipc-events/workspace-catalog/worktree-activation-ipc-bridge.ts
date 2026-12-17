import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  invalidateWorkspaceNavigation,
  navigateWithActivation
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import { selectRevealedTabInWorktree } from '@/runtime/window-ownership/window-ownership-tab-reveal'
import type { createWorktreeEventRuntime } from './worktree-event-runtime'
import { useAppStore } from '@/store/index'

export function registerWorktreeActivationIpcBridge(
  unsubs: (() => void)[],
  worktreeRuntime: ReturnType<typeof createWorktreeEventRuntime>
): void {
  const controller = new AbortController()
  unsubs.push(
    () => controller.abort(),
    window.api.ui.onActivateWorktree((request) => {
      const { repoId, worktreeId, executionHostId, tabId, setup, startup, defaultTabs } = request
      const { providesInitialSurface } = request
      const state = useAppStore.getState()
      if (
        tabId &&
        state.activeWorktreeId === worktreeId &&
        (!executionHostId || executionHostId === state.activeWorkspaceExecutionHostId)
      ) {
        invalidateWorkspaceNavigation()
        state.setActiveView('terminal')
        if (selectRevealedTabInWorktree(worktreeId, tabId)) {
          return
        }
      }
      if (parseWorkspaceKey(worktreeId)?.type === 'folder' || !repoId) {
        navigateWithActivation(({ activateAndRevealWorkspace }) => {
          const activated = activateAndRevealWorkspace(worktreeId, {
            ...(executionHostId ? { executionHostId } : {}),
            ...(providesInitialSurface ? { providesInitialSurface } : {}),
            fromOwnerRouting: true
          })
          if (tabId && activated !== false) {
            selectRevealedTabInWorktree(worktreeId, tabId)
          }
        }, controller.signal)
        return
      }
      const allowRuntimeEnvironment = Boolean(executionHostId?.startsWith('runtime:'))
      void worktreeRuntime
        .activateNotifiedWorktree(
          {
            type: 'activateWorktree',
            repoId,
            worktreeId,
            ...(setup ? { setup } : {}),
            ...(startup ? { startup } : {}),
            ...(defaultTabs ? { defaultTabs } : {}),
            ...(providesInitialSurface ? { providesInitialSurface } : {})
          },
          {
            allowRuntimeEnvironment,
            ...(executionHostId ? { executionHostId } : {}),
            fromOwnerRouting: true,
            isCurrent: () => !controller.signal.aborted,
            ...(tabId ? { onActivated: () => selectRevealedTabInWorktree(worktreeId, tabId) } : {})
          }
        )
        .catch((error) => console.error('Failed to activate CLI-created worktree:', error))
    })
  )
}

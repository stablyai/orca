import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  invalidateWorkspaceNavigation,
  navigateWithActivation
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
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
      if (request.portUrl) {
        void import('@/lib/workspace-ports/workspace-port-actions')
          .then(({ openRoutedWorkspacePort }) => openRoutedWorkspacePort(request))
          .catch(() => false)
          .then((opened) => opened || showBrowserOpenFailure(null))
        return
      }
      const { repoId, worktreeId, executionHostId, tabId, providesInitialSurface } = request
      const state = useAppStore.getState()
      const active = state.activeWorktreeId === worktreeId
      const direct = parseWorkspaceKey(worktreeId)?.type === 'folder' || !repoId
      const host =
        executionHostId ?? (tabId && active ? state.activeWorkspaceExecutionHostId : null)
      const target = workspaceRevealTarget(
        useAppStore.getState,
        { worktreeId, executionHostId: host ?? (direct ? undefined : 'local') },
        controller.signal
      )
      if (
        tabId &&
        active &&
        (!host || host === state.activeWorkspaceExecutionHostId) &&
        target.isLive()
      ) {
        invalidateWorkspaceNavigation()
        state.setActiveView('terminal')
        if (selectRevealedTabInWorktree(target, tabId)) {
          return
        }
      }
      if (direct) {
        navigateWithActivation(({ activateAndRevealWorkspace }) => {
          const activated = activateAndRevealWorkspace(worktreeId, {
            executionHostId: target.executionHostId,
            ...(providesInitialSurface ? { providesInitialSurface } : {}),
            fromOwnerRouting: true
          })
          if (tabId && activated !== false) {
            selectRevealedTabInWorktree(target, tabId)
          }
        }, target.isLive)
        return
      }
      // A new CLI checkout can first acquire its publisher during discovery.
      const onActivated = tabId
        ? () => {
            const discovered = target.known
              ? target
              : workspaceRevealTarget(useAppStore.getState, target, controller.signal)
            selectRevealedTabInWorktree(discovered, tabId)
          }
        : undefined
      void worktreeRuntime
        .activateNotifiedWorktree(
          { ...request, type: 'activateWorktree', repoId },
          {
            allowRuntimeEnvironment: target.executionHostId.startsWith('runtime:'),
            ...(host ? { executionHostId: host } : {}),
            fromOwnerRouting: true,
            isCurrent: target.known ? target.isLive : () => !controller.signal.aborted,
            onActivated
          }
        )
        .catch((error) => console.error('Failed to activate CLI-created worktree:', error))
    })
  )
}

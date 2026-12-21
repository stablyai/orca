import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { dismissWorkspaceOverlays } from '@/lib/workspace/activation/workspace-surface-reveal'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import * as tabReveal from '@/runtime/window-ownership/window-ownership-tab-reveal'
import { useAppStore } from '@/store/index'
import type { WorktreeEventRuntime } from './worktree-event-runtime'

export function registerActivateWorktreeIpcBridge(
  unsubs: (() => void)[],
  worktreeRuntime: WorktreeEventRuntime
): void {
  unsubs.push(
    window.api.ui.onActivateWorktree((request) => {
      const folder = tabReveal.prepareFolderReveal(request)
      if (request.portUrl) {
        void import('@/lib/workspace-ports/workspace-port-actions')
          .then(({ openRoutedWorkspacePort }) => openRoutedWorkspacePort(request))
          .catch(() => false)
          .then((opened) => opened || showBrowserOpenFailure(null))
        return
      }
      const { repoId, worktreeId, executionHostId, tabId, providesInitialSurface } = request
      if (tabId && useAppStore.getState().activeWorktreeId === worktreeId) {
        useAppStore.getState().setActiveView('terminal')
        if (tabReveal.selectRevealedTabInWorktree(worktreeId, tabId)) {
          if (request.dismissOverlays) {
            dismissWorkspaceOverlays(useAppStore.getState())
          }
          return
        }
      }
      const reveal = (activated = true) => {
        if (activated) {
          folder.reveal?.()
        }
        if (tabId) {
          tabReveal.selectRevealedTabInWorktree(worktreeId, tabId)
        }
      }
      const routing = {
        fromOwnerRouting: true,
        ...(executionHostId ? { executionHostId } : {}),
        ...(request.dismissOverlays ? { dismissOverlays: true } : {})
      }
      if (parseWorkspaceKey(worktreeId)?.type === 'folder' || !repoId) {
        const activated = activateAndRevealWorkspace(worktreeId, {
          ...routing,
          ...(providesInitialSurface ? { providesInitialSurface: true } : {})
        })
        reveal(Boolean(activated))
        return
      }
      void worktreeRuntime
        .activateNotifiedWorktree(
          { ...request, type: 'activateWorktree', repoId },
          {
            isCurrent: folder.isCurrent,
            allowRuntimeEnvironment: Boolean(executionHostId?.startsWith('runtime:')),
            ...routing
          }
        )
        .then(() => reveal())
        .catch((error) => console.error('Failed to activate CLI-created worktree:', error))
    })
  )
}

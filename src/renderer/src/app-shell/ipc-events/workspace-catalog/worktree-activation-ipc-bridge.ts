import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import * as tabReveal from '@/app-shell/window-ownership/window-ownership-tab-reveal'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { WorktreeEventRuntime } from './worktree-event-runtime'

export function registerWorktreeActivationIpcBridge(
  unsubs: (() => void)[],
  worktreeRuntime: WorktreeEventRuntime
): void {
  unsubs.push(
    window.api.ui.onActivateWorktree((request) => {
      if (request.openedByUser) {
        // Noted on arrival: a notification's tab focus can open the workspace before the fetch below ends.
        noteUserWorkspaceSwitch(request.worktreeId)
      }
      const folder = tabReveal.prepareFolderReveal(request)
      if (request.portUrl) {
        void import('@/lib/workspace-ports/workspace-port-actions')
          .then(({ openRoutedWorkspacePort }) => openRoutedWorkspacePort(request))
          .catch(() => false)
          .then((opened) => opened || showBrowserOpenFailure(null))
        return
      }
      const { repoId, worktreeId, executionHostId, tabId, providesInitialSurface, keepFolds } =
        request
      if (tabId && useAppStore.getState().activeWorktreeId === worktreeId) {
        appStoreActions.setActiveView('terminal')
        if (tabReveal.selectRevealedTabInWorktree(worktreeId, tabId, request.leafId)) {
          return
        }
      }
      const reveal = (activated = true) =>
        tabReveal.finishWorktreeActivationReveal(folder, request, activated)
      if (parseWorkspaceKey(worktreeId)?.type === 'folder' || !repoId) {
        const activated = activateAndRevealWorkspace(worktreeId, {
          ...(executionHostId ? { executionHostId } : {}),
          ...(providesInitialSurface ? { providesInitialSurface } : {}),
          ...(keepFolds ? { keepFolds } : {}),
          fromOwnerRouting: true
        })
        reveal(Boolean(activated))
        return
      }
      void worktreeRuntime
        .activateNotifiedWorktree(
          { ...request, type: 'activateWorktree', repoId },
          {
            isCurrent: folder.isCurrent,
            allowRuntimeEnvironment:
              executionHostId?.startsWith('runtime:') === true ||
              (request.allowRuntimeEnvironment === true &&
                executionHostId === LOCAL_EXECUTION_HOST_ID),
            ...(executionHostId ? { executionHostId } : {}),
            ...(keepFolds ? { keepFolds } : {}),
            fromOwnerRouting: true
          }
        )
        .then(() => reveal())
        .catch((error) => console.error('Failed to activate CLI-created worktree:', error))
    })
  )
}

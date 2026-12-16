import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { selectRevealedTabInWorktree } from '@/runtime/window-ownership/window-ownership-tab-reveal'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { WorktreeEventRuntime } from './worktree-event-runtime'

export function registerWorktreeActivationIpcBridge(
  unsubs: (() => void)[],
  worktreeRuntime: WorktreeEventRuntime
): void {
  unsubs.push(
    window.api.ui.onActivateWorktree((request) => {
      const { repoId, worktreeId, executionHostId, tabId, setup, startup, defaultTabs } = request
      const { providesInitialSurface } = request
      if (tabId && useAppStore.getState().activeWorktreeId === worktreeId) {
        appStoreActions.setActiveView('terminal')
        if (selectRevealedTabInWorktree(worktreeId, tabId)) {
          return
        }
      }
      if (parseWorkspaceKey(worktreeId)?.type === 'folder' || !repoId) {
        activateAndRevealWorkspace(worktreeId, {
          ...(executionHostId ? { executionHostId } : {}),
          ...(providesInitialSurface ? { providesInitialSurface } : {}),
          fromOwnerRouting: true
        })
        if (tabId) {
          selectRevealedTabInWorktree(worktreeId, tabId)
        }
        return
      }
      const allowRuntimeEnvironment =
        executionHostId?.startsWith('runtime:') === true ||
        (request.allowRuntimeEnvironment === true && executionHostId === LOCAL_EXECUTION_HOST_ID)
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
            fromOwnerRouting: true
          }
        )
        .then(() => {
          if (tabId) {
            selectRevealedTabInWorktree(worktreeId, tabId)
          }
        })
        .catch((error) => console.error('Failed to activate CLI-created worktree:', error))
    })
  )
}

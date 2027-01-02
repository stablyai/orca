import React, { Suspense, useEffect, useRef } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWslMoveDialog, useWslMoveDialogStore } from './wsl-move-dialog-store'
import { collectWslMoveSleptPaneBindings } from './wsl-move-slept-pane-bindings'
import { followWslMoveOrchestratorStatus } from './move-status/wsl-move-orchestrator-status'
import { takeRecentWorkspaceSwitchWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWslDistroFromPath } from '@/runtime/hosts/preflight/local-preflight-context'
import { adoptWslMoveProgress } from './move-dialog/wsl-move-run-adoption'
import { restoreWslMoveFocus } from './move-dialog/wsl-move-focus-restore'
import { RecoverableRenderErrorBoundary } from '../error-boundaries/RecoverableRenderErrorBoundary'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useWslMoveQuitGuard } from './move-dialog/use-wsl-move-quit-guard'
import { noteWslBridgeProjectOpened } from './sidebar-prompts/wsl-bridge-opened-distros'

const WslMoveDialogModal = lazy(() =>
  import('./move-dialog/WslMoveDialogModal').then((m) => ({ default: m.WslMoveDialogModal }))
)

export default function WslMoveDialogController(): React.JSX.Element | null {
  const confirm = useConfirmationDialog()
  useWslMoveQuitGuard(true, confirm)
  const open = useWslMoveDialogStore(
    (s) => s.dialog.stage !== 'closed' && !('hidden' in s.dialog && s.dialog.hidden)
  )
  // The per-distro move state for the host rows' status lines, only while hosts are on.
  useEffect(() => followWslMoveOrchestratorStatus(), [])
  // A run this window did not start (it reloaded mid-move) still gets its progress and reload.
  useEffect(
    () =>
      window.api.wslMove.onProgress((progress) => {
        adoptWslMoveProgress(progress)
        restoreWslMoveFocus(progress)
      }),
    []
  )
  // Opening a bridge project is the trigger bridge users give; main checks it runs.
  const activePath = useAppStore((s) => {
    const scope = s.activeWorktreeId ? parseWorkspaceKey(s.activeWorktreeId) : null
    if (scope?.type === 'folder') {
      return findFolderWorkspaceOwner(s, scope.folderWorkspaceId)?.folderPath ?? null
    }
    return s.activeWorktreeId ? (findWorktreeById(s, s.activeWorktreeId)?.path ?? null) : null
  })
  const activeWslDistro = activePath ? getWslDistroFromPath(activePath) : null
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const reported = useRef<{ distro: string; byUser: boolean } | null>(null)
  useEffect(() => {
    if (!activeWslDistro || !activeWorktreeId) {
      reported.current = null
      return
    }
    const byUser = takeRecentWorkspaceSwitchWake(activeWorktreeId, 'wsl-move')
    const last = reported.current
    // Once per distro, and once more when the user opens a project after a restored one.
    if (last?.distro === activeWslDistro && (last.byUser || !byUser)) {
      return
    }
    reported.current = { distro: activeWslDistro, byUser }
    void window.api.wslMove.orchestratorProjectOpened(activeWslDistro, byUser)
  }, [activeWslDistro, activeWorktreeId])
  useEffect(() => {
    if (activePath) {
      noteWslBridgeProjectOpened(activePath)
    }
  }, [activePath])
  // An automatic move needs this window's slept-pane bindings, as the dialog's start does. Until the
  // saved terminals are back, or if that failed, the page has none to name: main waits, then gives up.
  const isRestored = useAppStoreKey('hydrationSucceeded')
  useEffect(() => {
    const subscribe = () =>
      isRestored
        ? window.api.wslMove.onOrchestratorSleptPanesRequest((requestId) => {
            let sleptPanes: ReturnType<typeof collectWslMoveSleptPaneBindings> | null = null
            try {
              sleptPanes = collectWslMoveSleptPaneBindings(useAppStore.getState())
            } catch (error) {
              console.error('[wsl-move] Could not collect the sleeping terminals', error)
            }
            void window.api.wslMove.answerOrchestratorSleptPanes(requestId, sleptPanes)
          })
        : undefined
    let stop = subscribe()
    const unsubscribe = window.api.agentStatus.onBackendReady?.(() => {
      stop?.()
      stop = subscribe()
      const last = reported.current
      if (last) {
        last.byUser = false
        void window.api.wslMove.orchestratorProjectOpened(last.distro, false).catch(() => {})
      }
      const dialog = getWslMoveDialog()
      if (dialog.stage === 'running' && dialog.adopted && dialog.progress) {
        adoptWslMoveProgress({
          ...dialog.progress,
          result: { outcome: 'refused', code: 'wsl_move_unavailable', detail: 'start-failed' }
        })
      }
    })
    return () => {
      stop?.()
      unsubscribe?.()
    }
  }, [isRestored])
  return open ? (
    <RecoverableRenderErrorBoundary boundaryId="modal.wsl-move" surface="modal" compact>
      <Suspense fallback={null}>
        <WslMoveDialogModal />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  ) : null
}

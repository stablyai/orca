import './assets/renderer.css'
import './lib/keyboard-layout/desktop-shortcut-layout'
import { StrictMode, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from './components/dismiss/confirmation/confirmation-dialog'
import DeleteWorktreeDialog from './components/sidebar/workspace-actions/deletion/DeleteWorktreeDialog'
import PreservedBranchBatchReviewModal from './components/sidebar/workspace-actions/deletion/preserved-branches/PreservedBranchBatchReviewModal'
import OrcaYamlTrustDialog from './components/sidebar/workspace-creation/hook-trust/OrcaYamlTrustDialog'
import WorkspaceSpacePage from './components/workspace-space/WorkspaceSpacePage'
import {
  fromSpaceWindowMessage,
  isSpaceWindowMessage,
  mergeSpaceWindowDeleteStates,
  mergeSpaceWindowState,
  type SpaceWindowState
} from './components/workspace-space/space-window-state'
import { RecoverableRenderErrorBoundary } from './components/error-boundaries/RecoverableRenderErrorBoundary'
import { applyDocumentTheme } from './app-shell/appearance/document-theme'
import { useAppThemePaint } from './app-shell/appearance/use-app-theme-paint'
import { buildAppFontFamily } from './app-shell/appearance/app-font-family'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { I18nProvider } from './i18n/I18nProvider'
import { hasInFlightWorkspaceSpaceScan } from './store/slices/workspace-cleanup/workspace-space'
import { useAppStore } from './store/index'
import { sanitizeTrustedOrcaHooks } from './store/slices/ui/ui-slice-hydration-sanitizers'
import { readTrustBeforeEachPrompt } from './runtime/repo-hooks/hook-trust-prompt-queue'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { installBodyOverlayAttributes } from './lib/overlay-interaction/body-overlay-attributes'
import { useReduceVisualEffects } from './hooks/theme/use-reduce-visual-effects'
import { registerBackgroundWorkerPausedIpcBridge } from '@/app-shell/ipc-events/native-app/background-worker-paused-ipc-bridge'

const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)
// Why before settings arrive: the window otherwise paints without a light or dark mode.
applyDocumentTheme('system', { disableTransitions: false })
readTrustBeforeEachPrompt(async () => {
  // A failed read counts as no approval, so the question is asked.
  const ui = await window.api.ui.get().catch(() => null)
  useAppStore.setState({ trustedOrcaHooks: sanitizeTrustedOrcaHooks(ui?.trustedOrcaHooks) })
})

function SpaceWindowRoot(): React.JSX.Element {
  const { t } = useTranslation()
  const settings = useAppStoreKey('settings')
  const activeModal = useAppStoreKey('activeModal')
  useReduceVisualEffects(settings?.reduceVisualEffects)
  useAppThemePaint()

  useEffect(() => {
    const api = window.api.workspaceSpace
    let mainDeleteStates: SpaceWindowState['deleteStateByWorktreeId'] = {}
    const offState = api.onWindowState?.((message) => {
      if (!isSpaceWindowMessage(message)) {
        return
      }
      const value = fromSpaceWindowMessage(message)
      const currentState = useAppStore.getState()
      const nextState = mergeSpaceWindowState(currentState, value, hasInFlightWorkspaceSpaceScan())
      const currentDeleteStates = useAppStore.getState().deleteStateByWorktreeId
      const incomingDeleteStates = value.deleteStateByWorktreeId
      const nextDeleteStates = mergeSpaceWindowDeleteStates(
        currentDeleteStates,
        incomingDeleteStates,
        mainDeleteStates
      )
      mainDeleteStates = incomingDeleteStates
      useAppStore.setState({
        ...nextState,
        deleteStateByWorktreeId: nextDeleteStates
      })
    })
    const offProgress = api.onProgress((progress) => {
      useAppStore.getState().applyWorkspaceSpaceProgress(progress)
    })
    void api.requestWindowState?.()
    void useAppStore.getState().hydrateWorkspaceSpaceFromCache()
    return () => {
      offState?.()
      offProgress()
    }
  }, [])

  // A scan run from this window can pause background work; the notice belongs here too.
  useEffect(() => {
    const unsubs: (() => void)[] = []
    registerBackgroundWorkerPausedIpcBridge(unsubs)
    return () => unsubs.forEach((unsub) => unsub())
  }, [])

  useEffect(() => {
    document.documentElement.style.setProperty(
      '--app-font-family',
      buildAppFontFamily(settings?.appFontFamily)
    )
  }, [settings?.appFontFamily])

  return (
    <RecoverableRenderErrorBoundary
      boundaryId="space-window.root"
      surface="app-root"
      title={t('workspaceSpace.window.errorTitle', 'Space hit an error.')}
      description={t(
        'workspaceSpace.window.errorDescription',
        'Close and reopen Space to try again.'
      )}
    >
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <div className="app-layout">
            <WorkspaceSpacePage />
          </div>
          {activeModal === 'delete-worktree' ? <DeleteWorktreeDialog /> : null}
          {activeModal === 'preserved-branch-review' ? <PreservedBranchBatchReviewModal /> : null}
          {activeModal === 'confirm-orca-yaml-hooks' ? <OrcaYamlTrustDialog /> : null}
        </ConfirmationDialogProvider>
        <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
      </TooltipProvider>
    </RecoverableRenderErrorBoundary>
  )
}

const root = document.getElementById('root')
if (!root) {
  throw new Error('Space window root not found.')
}
getOrCreateRendererRoot(root, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <SpaceWindowRoot />
    </I18nProvider>
  </StrictMode>
)

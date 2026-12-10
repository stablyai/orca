import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { NewWorkspaceComposerModal } from '@/components/new-workspace/composer/new-workspace-composer-modal-preload'
import { NewWorkspaceComposerLoadingFallback } from '@/components/new-workspace/composer/NewWorkspaceComposerLoadingFallback'
import { ModalBoundary } from './app-root-surface-boundaries'

const SidebarAgentSessionForkDialog = lazyWithRetry(
  () => import('@/components/terminal-pane/session-fork/SidebarAgentSessionForkDialog')
)

export function AppWorkspaceCreationModals({ activeModal }: { activeModal: string }) {
  if (activeModal === 'new-workspace-composer') {
    return (
      <Suspense fallback={<NewWorkspaceComposerLoadingFallback />}>
        <ModalBoundary boundaryId="modal.new-workspace-composer" resetKey>
          <NewWorkspaceComposerModal />
        </ModalBoundary>
      </Suspense>
    )
  }
  if (activeModal === 'agent-session-fork') {
    return (
      <Suspense fallback={null}>
        <ModalBoundary boundaryId="modal.agent-session-fork" resetKey>
          <SidebarAgentSessionForkDialog />
        </ModalBoundary>
      </Suspense>
    )
  }
  return null
}

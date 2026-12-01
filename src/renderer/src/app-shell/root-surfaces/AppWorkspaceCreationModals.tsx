import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import NewWorkspaceComposerModal from '@/components/new-workspace/composer/NewWorkspaceComposerModal'
import { ModalBoundary } from './app-root-surface-boundaries'

const SidebarAgentSessionForkDialog = lazyWithRetry(
  () => import('@/components/terminal-pane/session-fork/SidebarAgentSessionForkDialog')
)

export function AppWorkspaceCreationModals({ activeModal }: { activeModal: string }) {
  if (activeModal === 'new-workspace-composer') {
    // Keep Create in the entry bundle so a stale lazy chunk cannot strand users.
    return (
      <ModalBoundary boundaryId="modal.new-workspace-composer" resetKey>
        <NewWorkspaceComposerModal />
      </ModalBoundary>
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

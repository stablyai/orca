import { Suspense } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ModalBoundary } from './app-root-surface-boundaries'
import { SidebarAgentSessionForkDialog } from './app-root-lazy-surfaces'

export function AgentSessionForkSurface(): React.JSX.Element | null {
  const isOpen = useAppStoreKey('activeModal', (modal) => modal === 'agent-session-fork')
  return isOpen ? (
    <Suspense fallback={null}>
      <ModalBoundary boundaryId="modal.agent-session-fork" resetKey>
        <SidebarAgentSessionForkDialog />
      </ModalBoundary>
    </Suspense>
  ) : null
}

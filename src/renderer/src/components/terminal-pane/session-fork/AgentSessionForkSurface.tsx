import { Suspense, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const SidebarAgentSessionForkDialog = lazyWithRetry(() => import('./SidebarAgentSessionForkDialog'))

export function AgentSessionForkSurface(): React.JSX.Element | null {
  const isOpen = useAppStoreKey('activeModal', (modal) => modal === 'agent-session-fork')
  const modalData = useAppStoreKey('modalData')
  // Setup approval takes over the modal slot, so a fork that started keeps its own request.
  const [started, setStarted] = useState<typeof modalData | null>(null)
  const request = isOpen ? modalData : started
  if (!request) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <SidebarAgentSessionForkDialog
        request={request}
        onStart={() => setStarted(request)}
        onClose={() => {
          setStarted(null)
          const state = useAppStore.getState()
          if (state.activeModal === 'agent-session-fork' && state.modalData === request) {
            appStoreActions.closeModal()
          }
        }}
      />
    </Suspense>
  )
}

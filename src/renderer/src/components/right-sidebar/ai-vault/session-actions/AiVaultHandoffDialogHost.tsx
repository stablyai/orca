import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAiVaultHandoffStore } from './ai-vault-handoff-store'

const AiVaultHandoffDialog = lazy(() => import('./AiVaultHandoffDialog'))

export function AiVaultHandoffDialogHost(): React.JSX.Element | null {
  const handoff = useAiVaultHandoffStore((state) => state.handoff)
  return handoff ? (
    <ModalBoundary boundaryId="modal.agent-session-handoff" resetKey>
      <AiVaultHandoffDialog handoff={handoff} />
    </ModalBoundary>
  ) : null
}

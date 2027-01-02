import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const OrcaYamlTrustDialog = lazy(() => import('./OrcaYamlTrustDialog'))

export function HookQuestionOverComposer(): React.JSX.Element | null {
  const open = useAppStoreKey('hookQuestionOverComposer', (question) => question !== null)
  return open ? (
    <ModalBoundary boundaryId="modal.orca-yaml-trust-over-composer" resetKey>
      <OrcaYamlTrustDialog />
    </ModalBoundary>
  ) : null
}

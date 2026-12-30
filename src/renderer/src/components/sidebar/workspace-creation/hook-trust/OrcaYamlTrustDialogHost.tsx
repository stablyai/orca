import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const OrcaYamlTrustDialog = lazy(() => import('./OrcaYamlTrustDialog'))

/** Mounted at the app root so trust prompts work from Settings and toasts when the sidebar is unmounted. */
export function OrcaYamlTrustDialogHost(): React.JSX.Element | null {
  const open = useAppStoreKey(
    'activeModal',
    (activeModal) => activeModal === 'confirm-orca-yaml-hooks'
  )
  return open ? (
    <ModalBoundary boundaryId="modal.orca-yaml-trust" resetKey>
      <OrcaYamlTrustDialog />
    </ModalBoundary>
  ) : null
}

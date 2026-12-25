import { Suspense } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { LazyModalId } from '../../lazy-modal-mount-state'
import { ModalBoundary } from './app-root-surface-boundaries'
import {
  FeatureTipsModal,
  FeatureWallModal,
  NewTabChooserDialog,
  QuickOpen,
  SetupGuideModal,
  WorkspaceCleanupDialog,
  WorkspaceCleanupSetupDialog
} from './app-root-lazy-surfaces'

/** Lazy modals kept mounted after first open; rendered under the shared Radix Tooltip provider. */
export function AppRootLazyModals({
  mountedLazyModalIds
}: {
  mountedLazyModalIds: ReadonlySet<LazyModalId>
}): React.JSX.Element {
  const activeModal = useAppStoreKey('activeModal')
  return (
    <Suspense fallback={null}>
      {mountedLazyModalIds.has('workspace-cleanup') ? (
        <ModalBoundary
          boundaryId="modal.workspace-cleanup"
          resetKey={activeModal === 'workspace-cleanup'}
        >
          <WorkspaceCleanupDialog />
        </ModalBoundary>
      ) : null}
      {activeModal === 'workspace-cleanup-setup' ? (
        <ModalBoundary boundaryId="modal.workspace-cleanup-setup" resetKey>
          <WorkspaceCleanupSetupDialog />
        </ModalBoundary>
      ) : null}
      {mountedLazyModalIds.has('quick-open') ? (
        <ModalBoundary boundaryId="modal.quick-open" resetKey={activeModal === 'quick-open'}>
          <QuickOpen />
        </ModalBoundary>
      ) : null}
      {mountedLazyModalIds.has('new-tab-chooser') ? (
        <ModalBoundary
          boundaryId="modal.new-tab-chooser"
          resetKey={activeModal === 'new-tab-chooser'}
        >
          <NewTabChooserDialog />
        </ModalBoundary>
      ) : null}
      {mountedLazyModalIds.has('setup-guide') ? (
        <ModalBoundary boundaryId="modal.setup-guide" resetKey={activeModal === 'setup-guide'}>
          <SetupGuideModal />
        </ModalBoundary>
      ) : null}
      {mountedLazyModalIds.has('feature-wall') ? (
        <ModalBoundary boundaryId="modal.feature-wall" resetKey={activeModal === 'feature-wall'}>
          <FeatureWallModal />
        </ModalBoundary>
      ) : null}
      {mountedLazyModalIds.has('feature-tips') ? (
        <ModalBoundary boundaryId="modal.feature-tips" resetKey={activeModal === 'feature-tips'}>
          <FeatureTipsModal />
        </ModalBoundary>
      ) : null}
    </Suspense>
  )
}

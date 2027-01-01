import { Suspense, useSyncExternalStore } from 'react'
import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { readServerFolderRequest, subscribeToServerFolderRequest } from './server-folder-picker'

const ServerFolderPickerDialog = lazy(() => import('./ServerFolderPickerDialog'))

/** Beside the app, not in it: Settings and open dialogs both ask for a folder. */
export function ServerFolderPickerDialogHost(): React.JSX.Element | null {
  const request = useSyncExternalStore(subscribeToServerFolderRequest, readServerFolderRequest)
  return request ? (
    <ModalBoundary boundaryId="modal.server-folder-picker" resetKey>
      <Suspense fallback={null}>
        <ServerFolderPickerDialog request={request} />
      </Suspense>
    </ModalBoundary>
  ) : null
}

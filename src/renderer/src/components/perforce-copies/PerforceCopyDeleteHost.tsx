import { Suspense } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

const PerforceCopyDeleteModal = lazyWithRetry(() => import('./PerforceCopyDeleteModal'))

/**
 * Mounted at the app root (in SidebarModalHost) and in the Space window: a copy's delete can start
 * from surfaces that exist without the workspace sidebar, such as Resource Usage or the jump palette.
 */
export function PerforceCopyDeleteHost(): React.JSX.Element | null {
  const open = useAppStoreKey('activeModal', (modal) => modal === 'delete-perforce-copy')
  return open ? (
    <Suspense fallback={null}>
      <PerforceCopyDeleteModal />
    </Suspense>
  ) : null
}

import { Suspense } from 'react'
import { useAppStore } from '@/store/index'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

const PerforceCopyDeleteModal = lazyWithRetry(() => import('./PerforceCopyDeleteModal'))

/**
 * Mounted where the delete-worktree dialog is (app root, Space window): a copy's delete can start
 * from surfaces that exist without the workspace sidebar, such as Resource Usage or the jump palette.
 */
export function PerforceCopyDeleteHost(): React.JSX.Element | null {
  const open = useAppStore((s) => s.activeModal === 'delete-perforce-copy')
  return open ? (
    <Suspense fallback={null}>
      <PerforceCopyDeleteModal />
    </Suspense>
  ) : null
}

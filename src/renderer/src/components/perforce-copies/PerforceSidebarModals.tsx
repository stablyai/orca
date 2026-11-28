import { Suspense } from 'react'
import { useAppStore } from '@/store/index'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { usePerforceCopySync } from './use-perforce-copy-sync'

const PerforceCopyDeleteModal = lazyWithRetry(() => import('./PerforceCopyDeleteModal'))
const PerforceCopyUpModal = lazyWithRetry(() => import('./PerforceCopyUpModal'))
const PerforceCopiesModal = lazyWithRetry(() => import('./PerforceCopiesModal'))
const PerforceOpenForEditDialog = lazyWithRetry(
  () => import('../right-sidebar/perforce/PerforceOpenForEditDialog')
)

/** Mounted beside the workspace sidebar: keeps Perforce copies in sync and shows their modals. */
export function PerforceSidebarModals(): React.JSX.Element {
  usePerforceCopySync()
  return (
    <Suspense fallback={null}>
      <PerforceSidebarModal />
    </Suspense>
  )
}

function PerforceSidebarModal(): React.JSX.Element | null {
  const activeModal = useAppStore((s) => s.activeModal)
  switch (activeModal) {
    case 'delete-perforce-copy':
      return <PerforceCopyDeleteModal />
    case 'copy-up-perforce-copy':
      return <PerforceCopyUpModal />
    case 'perforce-copies':
      return <PerforceCopiesModal />
    case 'perforce-open-for-edit':
      return <PerforceOpenForEditDialog />
    default:
      return null
  }
}

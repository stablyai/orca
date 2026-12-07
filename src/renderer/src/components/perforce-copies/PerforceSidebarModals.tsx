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
  // Why not a switch: every other modal belongs to another host component.
  if (activeModal === 'delete-perforce-copy') {
    return <PerforceCopyDeleteModal />
  }
  if (activeModal === 'copy-up-perforce-copy') {
    return <PerforceCopyUpModal />
  }
  if (activeModal === 'perforce-copies') {
    return <PerforceCopiesModal />
  }
  if (activeModal === 'perforce-open-for-edit') {
    return <PerforceOpenForEditDialog />
  }
  return null
}

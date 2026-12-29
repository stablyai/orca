import { Suspense, type JSX } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { getContextualTour } from '#shared/feature-education/contextual-tours/contextual-tours'
import { usePendingWorkspaceView } from '@/components/contextual-tours/sidebar-view-choice'

const SidebarViewExample = lazyWithRetry(() => import('./SidebarViewExample'), {
  reloadKey: 'sidebar-view-example',
  canRecover: () => false
})

export function LazySidebarViewExample({
  workspaces,
  onShownChange
}: {
  workspaces: boolean
  onShownChange: (shown: boolean) => void
}): JSX.Element | null {
  const pending = usePendingWorkspaceView()
  const showing = useAppStoreFields(
    ['activeContextualTourId', 'activeContextualTourStepIndex'],
    ({ activeContextualTourId, activeContextualTourStepIndex }) =>
      activeContextualTourId === 'unified-sidebar' &&
      getContextualTour(activeContextualTourId).steps[activeContextualTourStepIndex]?.id ===
        'unified-sidebar-view'
  )
  return showing ? (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.view-example"
      surface="sidebar"
      fallback={() => null}
    >
      <Suspense fallback={null}>
        <SidebarViewExample workspaces={pending ?? workspaces} onShownChange={onShownChange} />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  ) : null
}

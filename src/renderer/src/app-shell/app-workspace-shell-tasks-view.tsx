import { Suspense, useState, type ReactNode } from 'react'
import type { TopLevelView } from '../../../shared/ui-chrome/ui-chrome-types'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useTranslate } from '@/i18n/use-translate'
import { OverlayAllowedContext } from '@/lib/overlay-allowed-context'

export function AppWorkspaceShellTasksView({
  activeView,
  children
}: {
  activeView: TopLevelView
  children: ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const isVisible = activeView === 'tasks'
  // Why: skip the Tasks bundle until the first visit; a ref latch would survive a discarded render.
  const [hasMountedTasksView, setHasMountedTasksView] = useState(false)
  if (isVisible && !hasMountedTasksView) {
    setHasMountedTasksView(true)
  }
  if (!hasMountedTasksView) {
    return null
  }

  return (
    <OverlayAllowedContext.Provider value={isVisible}>
      <div
        className={isVisible ? 'flex flex-1 min-w-0 min-h-0' : 'hidden flex-1 min-w-0 min-h-0'}
        hidden={!isVisible}
        inert={!isVisible}
        aria-hidden={!isVisible}
        data-app-workspace-shell-tasks-view=""
      >
        {/* Hidden Tasks can still fail or load late; neither may take over the page now showing. */}
        <Suspense fallback={null}>
          <RecoverableRenderErrorBoundary
            boundaryId="page.tasks"
            surface="page"
            className="flex-1"
            resetKey={isVisible}
            title={t('auto.App.b7a714db1e', 'This page hit an error.')}
            description={t(
              'auto.App.03a14f6b5b',
              'Retry the page or navigate to another Orca surface.'
            )}
          >
            {children}
          </RecoverableRenderErrorBoundary>
        </Suspense>
      </div>
    </OverlayAllowedContext.Provider>
  )
}

export function renderTasksView(activeView: TopLevelView, page: ReactNode): ReactNode {
  return <AppWorkspaceShellTasksView activeView={activeView}>{page}</AppWorkspaceShellTasksView>
}

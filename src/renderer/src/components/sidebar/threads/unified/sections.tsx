import { memo, useCallback, useState } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { LoadingMarker, SidebarLoadingBoundary } from '../../SidebarLoadingStatus'
import {
  ProjectsShortcutContext,
  useProjectsShortcutGate
} from '../../worktree-list/controls/use-projects-collapse-shortcut'
import { useHeldWorkspaceRevealRequest } from '../../worktree-list/navigation/use-workspace-reveal-body-redirect'

export { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'

const UnifiedThreadsHost = lazyWithPreload(() => import('./UnifiedThreadsHost'))
const UnifiedThreadList = lazyWithPreload(() => import('./UnifiedThreadList'))

/** Keep recording thread history and notifications on pages without a sidebar. */
export const UnifiedThreads = memo(function UnifiedThreads(): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.unifiedThreads"
      surface="sidebar"
      fallback={() => null}
    >
      <UnifiedThreadsHost.WithFallback recoveryEnabled fallback={null} />
    </RecoverableRenderErrorBoundary>
  )
})

export function ThreadListSection({
  visible,
  collapseTarget
}: {
  visible: boolean
  collapseTarget: HTMLElement | null
}): React.JSX.Element {
  const collapseShortcut = useProjectsShortcutGate(true)
  // Holds "Reveal current" until the list has loaded and listens for it.
  const [listening, setListening] = useState(false)
  const releaseReveal = useHeldWorkspaceRevealRequest(listening ? null : 'projects')
  const handleRevealReady = useCallback(() => {
    setListening(true)
    releaseReveal()
  }, [releaseReveal])
  return (
    <ProjectsShortcutContext.Provider value={collapseShortcut}>
      <RecoverableRenderErrorBoundary boundaryId="sidebar.unifiedThreadList" surface="sidebar">
        <SidebarLoadingBoundary section="threads">
          <UnifiedThreadList.WithFallback
            recoveryEnabled={visible}
            visible={visible}
            collapseTarget={collapseTarget}
            onRevealReady={handleRevealReady}
            fallback={<LoadingMarker active={visible} />}
          />
        </SidebarLoadingBoundary>
      </RecoverableRenderErrorBoundary>
    </ProjectsShortcutContext.Provider>
  )
}

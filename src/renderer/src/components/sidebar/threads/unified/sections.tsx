import { useCallback, useState } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SidebarLoadingStatus } from '../../SidebarLoadingStatus'
import {
  ProjectsShortcutContext,
  useProjectsShortcutGate
} from '../../worktree-list/controls/use-projects-collapse-shortcut'
import { useHeldWorkspaceRevealRequest } from '../../worktree-list/navigation/use-workspace-reveal-body-redirect'

export { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'

const UnifiedThreadsHost = lazyWithPreload(() => import('./UnifiedThreadsHost'))
const UnifiedThreadList = lazyWithPreload(() => import('./UnifiedThreadList'))

/** Stays mounted across sidebar toggles, so one owner records the thread history. */
export function UnifiedThreads({
  enabled,
  ...props
}: {
  enabled: boolean
  onOpen: () => void
}): React.JSX.Element | null {
  const on = useAppStoreKey(
    'settings',
    (settings) => enabled && settings?.experimentalUnifiedSidebar === true
  )
  return on ? (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.unifiedThreads"
      surface="sidebar"
      fallback={() => null}
    >
      <UnifiedThreadsHost.WithFallback {...props} recoveryEnabled fallback={null} />
    </RecoverableRenderErrorBoundary>
  ) : null
}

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
        <UnifiedThreadList.WithFallback
          recoveryEnabled={visible}
          visible={visible}
          collapseTarget={collapseTarget}
          onRevealReady={handleRevealReady}
          fallback={<SidebarLoadingStatus section="workspaces" delayMs={350} />}
        />
      </RecoverableRenderErrorBoundary>
    </ProjectsShortcutContext.Provider>
  )
}

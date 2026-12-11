import { Suspense } from 'react'
import { lazyWithRetry as lazy } from './startup/lazy-with-retry'
import { useAppStore } from '../store'
import { useGitStatusPolling } from '../components/right-sidebar/source-control/sync/useGitStatusPolling'
import { useWebSessionTabsSync } from '../runtime/web-session-tabs-sync/use-web-session-tabs-sync'
import { useVisibleReviewRefreshReporting } from '../store/slices/hosted-review/refresh/use-visible-review-refresh-reporting'
import { useRemoteHostPRAutoRefreshCadence } from '../store/github/refresh/use-remote-host-pr-auto-refresh-cadence'
import { useBotPanelMemory } from '../components/bots/use-bot-panel-memory'

const EditorExternalWatchHost = lazy(() =>
  import('../hooks/EditorExternalWatchHost').then((module) => ({
    default: module.EditorExternalWatchHost
  }))
)
const ClosedEditorTabCleanupHost = lazy(() =>
  import('../components/editor/model-lifetime/retention/ClosedEditorTabCleanupHost').then(
    (module) => ({
      default: module.ClosedEditorTabCleanupHost
    })
  )
)

/** Hosts services that track the active workspace, so a switch re-renders this null node instead of App. */
export function ActiveWorkspaceSyncGate(): React.JSX.Element {
  const workspaceSessionReady = useAppStore((s) => s.workspaceSessionReady)
  useWebSessionTabsSync()
  // Learn each paired host's PR auto-refresh setting before the schedulers below plan with it.
  useRemoteHostPRAutoRefreshCadence()
  useVisibleReviewRefreshReporting()
  // Poll above the removable sidebar to keep rebase/merge badges fresh; wait for session readiness to protect first paint.
  useGitStatusPolling({ enabled: workspaceSessionReady })
  // Above the sidebar, which Settings and other full pages unmount while navigation goes on.
  useBotPanelMemory()
  return (
    <Suspense fallback={null}>
      {/* Watch files above Explorer so editor changes still arrive on Source Control/Checks. */}
      <EditorExternalWatchHost />
      <ClosedEditorTabCleanupHost />
    </Suspense>
  )
}

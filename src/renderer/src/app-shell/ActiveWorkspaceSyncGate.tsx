import { getCachedHasAnyWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useSourceControlWatchConsumers } from '../components/editor/external-changes/watching/source-control-watch-consumers'
import { useWebSessionTabsSync } from '../runtime/web-session-tabs-sync/use-web-session-tabs-sync'
import { useVisibleReviewRefreshReporting } from '../store/slices/hosted-review/refresh/use-visible-review-refresh-reporting'
import { useRemoteHostPRAutoRefreshCadence } from '../store/github/refresh/use-remote-host-pr-auto-refresh-cadence'
import { useBotPanelMemory } from '../components/bots/use-bot-panel-memory'
import { LazyBackgroundService } from './LazyBackgroundService'
import { useWindowTitle } from './use-window-title'

const GitStatusPolling = lazy(() =>
  import('../components/right-sidebar/source-control/sync/useGitStatusPolling').then((module) => ({
    default: module.GitStatusPolling
  }))
)
const EditorExternalWatch = lazy(() =>
  import('../hooks/useEditorExternalWatch').then((module) => ({
    default: module.EditorExternalWatch
  }))
)

function ActiveWorkspaceSessionSync(): null {
  useWebSessionTabsSync()
  // Learn each paired host's PR auto-refresh setting before the schedulers below plan with it.
  useRemoteHostPRAutoRefreshCadence()
  useVisibleReviewRefreshReporting()
  return null
}

function WindowTitle(): null {
  useWindowTitle()
  return null
}

function BotPanelMemory(): null {
  // Above the sidebar, which Settings and other full pages unmount while navigation goes on.
  useBotPanelMemory()
  return null
}

/** Hosts services that track the active workspace, so a switch re-renders these nodes instead of App. */
export function ActiveWorkspaceSyncGate(): React.JSX.Element {
  // Session readiness never reverts, so mounting at ready matches the old enabled flag.
  const workspaceSessionReady = useAppStoreKey('workspaceSessionReady')
  // Watch targets come only from open files, the active workspace's sidebar and Source Control sections.
  const hasOpenFiles = useAppStoreKey('openFiles', (openFiles) => openFiles.length > 0)
  const hasActiveWorkspace = useAppStoreKey('activeWorktreeId', (id) => id !== null)
  // Polling reads only the active workspace and known worktrees, so an empty Landing has nothing to poll.
  const hasPollableWorktree = useAppStoreFields(
    ['activeWorktreeId', 'worktreesByRepo'],
    (state) =>
      state.activeWorktreeId !== null || getCachedHasAnyWorktrees(selectWorktreesByRepo(state))
  )
  const hasSourceControlSections = useSourceControlWatchConsumers().length > 0
  return (
    <>
      <ActiveWorkspaceSessionSync />
      <WindowTitle />
      {/* Poll above the removable sidebar to keep rebase/merge badges fresh; wait for session readiness to protect first paint. */}
      {workspaceSessionReady && hasPollableWorktree ? (
        <LazyBackgroundService boundaryId="app.background.git-status-polling">
          <GitStatusPolling />
        </LazyBackgroundService>
      ) : null}
      {/* Watch files above Explorer so editor changes still arrive on Source Control/Checks. */}
      {hasOpenFiles || hasActiveWorkspace || hasSourceControlSections ? (
        <LazyBackgroundService boundaryId="app.background.editor-external-watch">
          <EditorExternalWatch />
        </LazyBackgroundService>
      ) : null}
      <BotPanelMemory />
    </>
  )
}

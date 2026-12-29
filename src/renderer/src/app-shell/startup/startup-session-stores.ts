import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { useAppStore } from '../../store/index'
import { timeRendererStartupSyncStep } from '../../startup/startup-diagnostics'
import { collectFolderWorkspaceKeysFromSession } from '../../lib/workspace/persistence/workspace-session-hydration-keys'
import type { WorkspaceSessionHostRead } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import { seedHydratedMainOwnedSessionBaselines } from '../../lib/workspace/persistence/window-layout-copy-state'
import { collectWslMovedWorkspaceKeysFromSession } from '../../store/repos/wsl-moved-projects'
import { noteLaunchSessionPanes } from '../../lib/workspace/persistence/launch-session-panes'
import { loadChunkWithRetry } from './lazy-with-retry'
import type { StartupActions } from './startup-actions-selector'
import type * as LayoutStreamsModule from './reconcile-hydrated-workspace-tab-models'

type WorkspaceLayoutStreams = typeof LayoutStreamsModule

/** Loads the layout streams beside the session reads, off the boot graph; hydration awaits it. */
export function loadWorkspaceLayoutStreams(): Promise<WorkspaceLayoutStreams> {
  const loading = loadChunkWithRetry(() => import('./reconcile-hydrated-workspace-tab-models'), {
    reloadKey: 'startup-workspace-layout-streams'
  })
  // Handled where hydration awaits it; a failure before then must not surface as unhandled.
  loading.catch(() => {})
  return loading
}

/** Hydrate the session stores from the startup read, then start the layout streams in the same step. */
export function hydrateStartupSessionStores(
  actions: StartupActions,
  sessionRead: WorkspaceSessionHostRead,
  layoutStreams: WorkspaceLayoutStreams
): void {
  const sessionHydrationOptions = {
    additionalValidWorkspaceKeys: collectFolderWorkspaceKeysFromSession(sessionRead.session),
    wslMovedChatWorkspaceKeys: collectWslMovedWorkspaceKeysFromSession(
      sessionRead.session,
      useAppStore.getState().wslMovedProjects,
      sessionRead.runtimeHostIdByWorkspaceSessionKey
    )
  }
  noteLaunchSessionPanes(sessionRead.session)
  runAsAutomaticWorkspaceOpen(() =>
    timeRendererStartupSyncStep('hydrate-session-stores', () => {
      // The read's host-ownership fields are named as the hydration options it feeds.
      actions.hydrateWorkspaceSession(sessionRead.session, {
        ...sessionRead,
        ...sessionHydrationOptions
      })
      actions.hydrateTabsSession(sessionRead.session, sessionHydrationOptions)
      actions.hydrateEditorSession(sessionRead.session, sessionHydrationOptions)
      actions.hydrateBrowserSession(sessionRead.session, sessionHydrationOptions)
      seedHydratedMainOwnedSessionBaselines(
        sessionRead.hydratedMainOwnedSessionsByHost,
        workspacesHeldNow()
      )
      layoutStreams.startHydratedWorkspaceLayoutStreams()
    })
  )
  useAppStore.setState({ startupSessionHydrated: true })
}

/** Whether the window holds any tab or file of a workspace, as of now. */
function workspacesHeldNow(): (key: string) => boolean {
  const { tabsByWorktree, unifiedTabsByWorktree, browserTabsByWorktree, openFiles } =
    useAppStore.getState()
  const withFiles = new Set(openFiles.map((file) => file.worktreeId))
  return (key) =>
    withFiles.has(key) ||
    [tabsByWorktree, unifiedTabsByWorktree, browserTabsByWorktree].some(
      (tabs) => (tabs[key]?.length ?? 0) > 0
    )
}

import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { useAppStore } from '../../store/index'
import { timeRendererStartupSyncStep } from '../../startup/startup-diagnostics'
import { collectFolderWorkspaceKeysFromSession } from '../../lib/workspace/persistence/workspace-session-hydration-keys'
import type { WorkspaceSessionHostRead } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import { seedHydratedMainOwnedSessionBaselines } from '../../lib/workspace/persistence/window-layout-copy-state'
import { collectWslMovedWorkspaceKeysFromSession } from '../../store/repos/wsl-moved-projects'
import { noteLaunchSessionPanes } from '../../lib/workspace/persistence/launch-session-panes'
import { noteRestoredActiveEditor } from '../../store/slices/editor/hydration/restored-active-editor'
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
      noteRestoredActiveEditor(useAppStore.getState().activeFileId)
      seedHydratedMainOwnedSessionBaselines(sessionRead.hydratedMainOwnedSessionsByHost)
      layoutStreams.startHydratedWorkspaceLayoutStreams()
    })
  )
  useAppStore.setState({ startupSessionHydrated: true })
}

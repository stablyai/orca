import { useAppStore } from '../../store/index'
import { timeRendererStartupSyncStep } from '../../startup/startup-diagnostics'
import { collectFolderWorkspaceKeysFromSession } from '../../lib/workspace/persistence/workspace-session-hydration-keys'
import type { WorkspaceSessionHostRead } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import { seedHydratedMainOwnedSessionBaselines } from '../../lib/workspace/persistence/window-layout-copy-state'
import { collectWslMovedWorkspaceKeysFromSession } from '../../store/repos/wsl-moved-projects'
import { noteLaunchSessionPanes } from '../../lib/workspace/persistence/launch-session-panes'
import { isBotViewWindow } from '../../lib/workspace/ownership/window-ownership-identity'
import { hydrateBotViewWindowStartupState } from '../storage/bot-view-window-persistence'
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
  if (isBotViewWindow()) {
    // Independent bot-view windows hydrate from their own window-list payload and never attach to main's shared workspace layout stream.
    void hydrateBotViewWindowStartupState()
    return
  }
  const sessionHydrationOptions = {
    additionalValidWorkspaceKeys: collectFolderWorkspaceKeysFromSession(sessionRead.session),
    wslMovedChatWorkspaceKeys: collectWslMovedWorkspaceKeysFromSession(
      sessionRead.session,
      useAppStore.getState().wslMovedProjects,
      sessionRead.runtimeHostIdByWorkspaceSessionKey
    )
  }
  noteLaunchSessionPanes(sessionRead.session)
  timeRendererStartupSyncStep('hydrate-session-stores', () => {
    // The read's host-ownership fields are named as the hydration options it feeds.
    actions.hydrateWorkspaceSession(sessionRead.session, {
      ...sessionRead,
      ...sessionHydrationOptions
    })
    actions.hydrateTabsSession(sessionRead.session, sessionHydrationOptions)
    actions.hydrateEditorSession(sessionRead.session, sessionHydrationOptions)
    actions.hydrateBrowserSession(sessionRead.session, sessionHydrationOptions)
    seedHydratedMainOwnedSessionBaselines(sessionRead.hydratedMainOwnedSessionsByHost)
    layoutStreams.startHydratedWorkspaceLayoutStreams()
  })
  useAppStore.setState({ startupSessionHydrated: true })
}

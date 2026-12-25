import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { useAppStore } from '../../store/index'
import { preloadTerminalWorkbench } from '../AppWorkspaceShell'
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

function sessionHasOpenChatTab(session: WorkspaceSessionState, worktreeId: string): boolean {
  const groups = session.tabGroups?.[worktreeId]
  const tabs = session.unifiedTabs?.[worktreeId]
  if (groups?.length && tabs?.length) {
    const activeTabIds = new Set(groups.map((group) => group.activeTabId))
    return tabs.some(
      (tab) =>
        activeTabIds.has(tab.id) && (tab.contentType === 'agent-session' || tab.viewMode === 'chat')
    )
  }
  return session.activeTabTypeByWorktree?.[worktreeId] === 'agent-session'
}

/** Warms the workbench and open chat chunks during worktree hydration; failures stay silent so normal render retries. */
export function preloadRestoredSessionChunks(session: WorkspaceSessionState): void {
  const activeWorktreeId = session.activeWorktreeId
  if (!activeWorktreeId) {
    return
  }
  preloadTerminalWorkbench()
  if (sessionHasOpenChatTab(session, activeWorktreeId)) {
    void import('../../components/native-chat/NativeChatView').catch(() => {})
  }
}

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

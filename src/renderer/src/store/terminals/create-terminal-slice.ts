import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { TerminalSlice, TerminalStoreGet } from './terminal-state'

import { createTerminalEphemeralActions } from './terminal-ephemeral-state'
import { createTerminalTabCreationActions } from './tabs/creation/terminal-tab-creation'
import { createTerminalTabAgentLaunchPaneActions } from './tabs/creation/terminal-tab-agent-launch-pane'
import { createActiveWorkspaceTerminalActions } from './tabs/creation/terminal-active-workspace-creation'
import { createTerminalTabCloseActions } from './retirement/terminal-tab-close'
import { closePendingCreatedTerminalTab } from './retirement/terminal-tab-close-layout-owner'
import { createTerminalTabNavigationActions } from './tabs/terminal-tab-navigation'
import { createTerminalTabPresentationActions } from './tabs/presentation/terminal-tab-presentation'
import { createTerminalTabAppearanceActions } from './tabs/presentation/terminal-tab-appearance'
import { routeTerminalTabChangesThroughLayoutOwner } from './tabs/presentation/terminal-tab-layout-owner-actions'
import { createTerminalPtyBindingActions } from './pty/terminal-pty-bindings'
import { createTerminalPtyReleaseActions } from './pty/terminal-pty-release'
import { createTerminalUnverifiedPtyLossActions } from './pty/terminal-unverified-pty-loss'
import { createTerminalDisownedPtySourceActions } from './pty/terminal-disowned-pty-sources'
import { createTerminalShutdownActions } from './sleep/terminal-shutdown'
import { createTerminalRestartActions } from './pty/terminal-restart-state'
import { createTerminalLayoutActions } from './layout/terminal-layout-state'
import { createTerminalStartupQueueActions } from './tabs/creation/terminal-startup-queues'
import { createWorkspaceTerminalHydrationActions } from './hydration/workspace-terminal-hydration'
import { createWorkspaceTerminalReconnectActions } from './hydration/workspace-terminal-reconnect'
import { createPairedTerminalTabCloseIntentSlice } from './retirement/paired-terminal-tab-close-intent-actions'
import { recordTerminalTabRename } from '@/lib/agent-session/history/session-names/terminal-session-name-recording'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { getTerminalTabOwnerWorktreeIds } from './ownership/terminal-tab-owner-index'
import { createLazyActionGroup } from '../slices/worktrees/lazy-core-slice-actions'

export const createTerminalSlice: (
  ...args: [
    ...Parameters<StateCreator<AppState, [], [], TerminalSlice>>,
    isClaudeAgent?: Parameters<typeof createTerminalEphemeralActions>[2]
  ]
) => TerminalSlice = (set, get, api, isClaudeAgent = undefined) => ({
  tabsByWorktree: {},
  activeTabId: null,
  activeTabIdByWorktree: {},
  ptyIdsByTabId: {},
  runtimePaneTitlesByTabId: {},
  runtimePaneTitleAuthoritativeRevisionByTabId: {},
  suppressedPtyExitIds: {},
  pendingPtyShutdownIds: {},
  pendingPaneAccountRestarts: {},
  codexRestartNoticeByPtyId: {},
  expandedPaneByTabId: {},
  canExpandPaneByTabId: {},
  terminalLayoutsByTabId: {},
  terminalPaneStartsByPaneKey: {},
  terminalPaneResumeOutcomesByPaneKey: {},
  terminalPaneLaunchStatusesByPaneKey: {},
  localOnlyScrollbackByTabId: {},
  pendingStartupByTabId: {},
  pendingInitialCwdByTabId: {},
  pendingIssueCommandSplitByTabId: {},
  automaticAgentResumeClaimsByTabId: {},
  nativeChatLaunchPromptByTabId: {},
  nativeChatLaunchDraftByTabId: {},
  tabBarOrderByWorktree: {},
  workspaceSessionReady: false,
  terminalStartupRestorationReady: false,
  setTerminalStartupRestorationReady: (value) => {
    set({ terminalStartupRestorationReady: value })
  },
  restoredRuntimeHostIdByWorkspaceSessionKey: {},
  contestedHostWorkspaceSessions: {},
  contestedPrimaryHostBySessionKey: {},
  hydratedRuntimeSessionHostIds: [],
  defaultTerminalTabsAppliedByWorktreeId: {},
  closedTerminalTabTombstonesByTabId: {},
  hydrationSucceeded: false,
  pendingReconnectWorktreeIds: [],
  pendingReconnectTabByWorktree: {},
  pendingReconnectPtyIdByTabId: {},
  lastKnownRelayPtyIdByTabId: {},
  unverifiedPtyLossTabIds: {},
  disownedPtyIds: {},
  pendingSnapshotByPtyId: {},
  pendingColdRestoreByPtyId: {},
  deferredSshReconnectTargets: [],
  deferredSshSessionIdsByTabId: {},
  cacheTimerByKey: {},
  lastTerminalInputAtByPaneKey: {},
  recentQuickCommandIdByGroup: {},
  ...createTerminalEphemeralActions(set, get, isClaudeAgent, api),
  ...createTerminalTabCreationActions(set, get),
  ...createTerminalTabAgentLaunchPaneActions(set),
  ...createActiveWorkspaceTerminalActions(set, get),
  ...withLayoutOwnerPendingTerminalTabClose(createTerminalTabCloseActions(set, get), get),
  ...createTerminalTabNavigationActions(set, get),
  ...withTerminalSessionNameRecording(
    withLayoutOwnerTerminalTabChanges(
      {
        ...createTerminalTabPresentationActions(set, get, api),
        ...createTerminalTabAppearanceActions(set, get)
      },
      get
    ),
    get
  ),
  ...createTerminalPtyBindingActions(set, get),
  ...createTerminalPtyReleaseActions(set, get),
  ...createTerminalUnverifiedPtyLossActions(set),
  ...createTerminalDisownedPtySourceActions(set),
  // Awaited by the idle hibernation sweep and re-validates the pane binding when it runs; loads on first call.
  shutdownCompletedAgentPaneForHibernation: createLazyActionGroup(() =>
    import('./sleep/terminal-pane-hibernation').then((m) =>
      m.createTerminalPaneHibernationActions(set, get)
    )
  )((actions) => actions.shutdownCompletedAgentPaneForHibernation),
  ...createTerminalShutdownActions(set, get),
  ...createTerminalRestartActions(set, get),
  ...createTerminalLayoutActions(set, get),
  ...createTerminalStartupQueueActions(set, get),
  ...createWorkspaceTerminalHydrationActions(set, get),
  ...createWorkspaceTerminalReconnectActions(set, get),
  ...createPairedTerminalTabCloseIntentSlice(set)
})

/** A terminal tab's own changes go to main first, from every caller. */
function withLayoutOwnerTerminalTabChanges<
  T extends Parameters<typeof routeTerminalTabChangesThroughLayoutOwner>[0]
>(actions: T, get: TerminalStoreGet): T {
  return { ...actions, ...routeTerminalTabChangesThroughLayoutOwner(actions, get) }
}

/** CloseTab on an in-flight main-first create routes to main once created. */
function withLayoutOwnerPendingTerminalTabClose<T extends Pick<TerminalSlice, 'closeTab'>>(
  actions: T,
  get: TerminalStoreGet
): T {
  return {
    ...actions,
    closeTab: (tabId, opts) => {
      if (closePendingCreatedTerminalTab(get, tabId, opts)) {
        return
      }
      actions.closeTab(tabId, opts)
    }
  }
}

/** Every rename, routed or not, names the tab's agent session before it lands, so a close right
 *  after keeps the name in Session History. */
export function withTerminalSessionNameRecording<
  T extends Pick<TerminalSlice, 'setTabCustomTitle'>
>(actions: T, get: TerminalStoreGet): T {
  return {
    ...actions,
    setTabCustomTitle: (tabId, title, opts) => {
      const state = get()
      const isTeammateTab = [...getTerminalTabOwnerWorktreeIds(state.tabsByWorktree, tabId)].some(
        isPersonWorkspaceKey
      )
      if (!isTeammateTab) {
        try {
          recordTerminalTabRename(state, tabId, title, {
            interactive: opts?.recordInteraction !== false
          })
        } catch (error) {
          // Remembering the name for Session History must never block the rename itself.
          console.warn('[terminal-session-names] could not record tab rename:', error)
        }
      }
      actions.setTabCustomTitle(tabId, title, opts)
    }
  }
}

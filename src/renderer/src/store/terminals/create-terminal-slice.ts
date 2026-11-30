import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { TerminalSlice, TerminalStoreGet } from './terminal-state'

import { createTerminalEphemeralActions } from './terminal-ephemeral-state'
import { createTerminalTabCreationActions } from './tabs/creation/terminal-tab-creation'
import { createTerminalTabAgentLaunchPaneActions } from './tabs/creation/terminal-tab-agent-launch-pane'
import { createActiveWorkspaceTerminalActions } from './tabs/creation/terminal-active-workspace-creation'
import { createTerminalTabCloseActions } from './retirement/terminal-tab-close'
import { createTerminalTabNavigationActions } from './tabs/terminal-tab-navigation'
import { createTerminalTabPresentationActions } from './tabs/presentation/terminal-tab-presentation'
import { createTerminalTabAppearanceActions } from './tabs/presentation/terminal-tab-appearance'
import type { routeTerminalTabChangesThroughLayoutOwner } from './tabs/presentation/terminal-tab-layout-owner-actions'
import { requireRendererLayoutOwner } from '@/runtime/workspace-layout/renderer-layout-owner-slot'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { createTerminalPtyBindingActions } from './pty/terminal-pty-bindings'
import { createTerminalPtyReleaseActions } from './pty/terminal-pty-release'
import { createTerminalUnverifiedPtyLossActions } from './pty/terminal-unverified-pty-loss'
import { createTerminalDisownedPtySourceActions } from './pty/terminal-disowned-pty-sources'
import { createTerminalPaneHibernationActions } from './sleep/terminal-pane-hibernation'
import { createTerminalShutdownActions } from './sleep/terminal-shutdown'
import { createTerminalRestartActions } from './pty/terminal-restart-state'
import { createTerminalLayoutActions } from './layout/terminal-layout-state'
import { createTerminalStartupQueueActions } from './tabs/creation/terminal-startup-queues'
import { createWorkspaceTerminalHydrationActions } from './hydration/workspace-terminal-hydration'
import { createWorkspaceTerminalReconnectActions } from './hydration/workspace-terminal-reconnect'
import { createPairedTerminalTabCloseIntentSlice } from './retirement/paired-terminal-tab-close-intent-actions'
import { recordTerminalTabRename } from '@/lib/agent-session/history/session-names/terminal-session-name-recording'

export const createTerminalSlice: (
  ...args: [
    ...Parameters<StateCreator<AppState, [], [], TerminalSlice>>,
    isClaudeAgent?: Parameters<typeof createTerminalEphemeralActions>[2]
  ]
) => TerminalSlice = (set, get, _api, isClaudeAgent = undefined) => ({
  tabsByWorktree: {},
  activeTabId: null,
  activeTabIdByWorktree: {},
  ptyIdsByTabId: {},
  runtimePaneTitlesByTabId: {},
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
  ...createTerminalEphemeralActions(set, get, isClaudeAgent),
  ...createTerminalTabCreationActions(set, get),
  ...createTerminalTabAgentLaunchPaneActions(set),
  ...createActiveWorkspaceTerminalActions(set, get),
  ...createTerminalTabCloseActions(set, get),
  ...createTerminalTabNavigationActions(set, get),
  ...withTerminalSessionNameRecording(
    withLayoutOwnerTerminalTabChanges(
      {
        ...createTerminalTabPresentationActions(set, get),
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
  ...createTerminalPaneHibernationActions(set, get),
  ...createTerminalShutdownActions(set, get),
  ...createTerminalRestartActions(set, get),
  ...createTerminalLayoutActions(set, get),
  ...createTerminalStartupQueueActions(set, get),
  ...createWorkspaceTerminalHydrationActions(set, get),
  ...createWorkspaceTerminalReconnectActions(set, get),
  ...createPairedTerminalTabCloseIntentSlice(set)
})

/** Switch point: a terminal tab's own changes go to main first, from every caller. */
function withLayoutOwnerTerminalTabChanges<
  T extends Parameters<typeof routeTerminalTabChangesThroughLayoutOwner>[0]
>(actions: T, get: TerminalStoreGet): T {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return actions
  }
  // Store construction runs before preload settles, so resolve the switch-on router on first call.
  let routed: ReturnType<typeof routeTerminalTabChangesThroughLayoutOwner> | null = null
  const getRouted = () =>
    (routed ??= requireRendererLayoutOwner().routeTerminalTabChangesThroughLayoutOwner(
      actions,
      get
    ))
  return {
    ...actions,
    setTabCustomTitle: (...args) => getRouted().setTabCustomTitle(...args),
    setTabColor: (...args) => getRouted().setTabColor(...args),
    setAiVaultTabTitle: (...args) => getRouted().setAiVaultTabTitle(...args),
    setGeneratedTabTitleFromAgentPrompt: (...args) =>
      getRouted().setGeneratedTabTitleFromAgentPrompt(...args),
    setGeneratedTabTitlesFromAgentPrompts: (...args) =>
      getRouted().setGeneratedTabTitlesFromAgentPrompts(...args),
    clearTabLaunchAgent: (...args) => getRouted().clearTabLaunchAgent(...args)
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
      try {
        recordTerminalTabRename(get(), tabId, title, {
          interactive: opts?.recordInteraction !== false
        })
      } catch (error) {
        // Remembering the name for Session History must never block the rename itself.
        console.warn('[terminal-session-names] could not record tab rename:', error)
      }
      actions.setTabCustomTitle(tabId, title, opts)
    }
  }
}

import { useCallback, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { toast } from 'sonner'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { useAppStore } from '@/store/index'
import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { findStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { flashChatPaneRim } from '@/components/terminal-pane/input/focus/focused-pane-rim-flash'
import { translate } from '@/i18n/i18n'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { findOriginalAiVaultSessionPane } from './ai-vault-original-pane'
import {
  createLazyAiVaultOriginalPaneIndex,
  findAiVaultSessionLiveStateInIndex,
  findAiVaultSessionPaneOwnerWorkspaceIdInIndex,
  findOriginalAiVaultSessionPaneInIndex
} from './ai-vault-original-pane-index'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

export function useAiVaultOriginalPaneActions(): {
  getOriginalPaneTarget: (
    session: AiVaultSession
  ) => ReturnType<typeof findOriginalAiVaultSessionPane>
  getSessionLiveState: (session: AiVaultSession) => AgentDotState | null
  getSessionPaneOwnerWorkspaceId: (session: AiVaultSession) => string | null
  isStructuredSessionOpen: (session: AiVaultSession) => boolean
  /** Settles false when the pane is gone and nothing was switched. */
  jumpToOriginalPane: (session: AiVaultSession) => Promise<boolean>
  closeOriginalPane: (session: AiVaultSession) => boolean
  jumpToWorktree: (worktreeId: string) => void
} {
  const originalPaneLookupState = useAppStore(
    useShallow((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey,
      agentConversationsByPaneKey: s.agentConversationsByPaneKey,
      repos: s.repos,
      worktreesByRepo: selectWorktreesByRepo(s),
      detectedWorktreesByRepo: selectDetectedWorktreesByRepo(s),
      folderWorkspaces: selectFolderWorkspaces(s),
      projectGroups: s.projectGroups,
      restoredRuntimeHostIdByWorkspaceSessionKey: s.restoredRuntimeHostIdByWorkspaceSessionKey,
      activeWorkspaceExecutionHostId: s.activeWorkspaceExecutionHostId,
      activeWorktreeId: s.activeWorktreeId,
      runtimeEnvironments: s.runtimeEnvironments,
      runtimeEnvironmentCatalogHydrated: s.runtimeEnvironmentCatalogHydrated,
      removedRuntimeEnvironmentIds: s.removedRuntimeEnvironmentIds,
      settings: s.settings,
      sleepingAgentSessionsByPaneKey: s.sleepingAgentSessionsByPaneKey,
      tabsByWorktree: s.tabsByWorktree,
      terminalLayoutsByTabId: s.terminalLayoutsByTabId,
      unifiedTabsByWorktree: s.unifiedTabsByWorktree
    }))
  )

  const isStructuredSessionOpen = useCallback(
    (session: AiVaultSession): boolean => {
      const structured = session.structuredSession
      return structured
        ? Boolean(
            findStructuredAgentSessionTab(originalPaneLookupState.unifiedTabsByWorktree, {
              workspaceId: structured.workspaceId,
              sessionId: structured.sessionId
            })
          )
        : false
    },
    [originalPaneLookupState.unifiedTabsByWorktree]
  )
  // Build on first lookup because loading, filtered, or collapsed views may render no rows.
  const getOriginalPaneIndex = useMemo(
    () => createLazyAiVaultOriginalPaneIndex(originalPaneLookupState),
    [originalPaneLookupState]
  )

  const getOriginalPaneTarget = useCallback(
    (session: AiVaultSession) =>
      findOriginalAiVaultSessionPaneInIndex(getOriginalPaneIndex(), session),
    [getOriginalPaneIndex]
  )

  const getSessionLiveState = useCallback(
    (session: AiVaultSession) =>
      findAiVaultSessionLiveStateInIndex(getOriginalPaneIndex(), session),
    [getOriginalPaneIndex]
  )

  const getSessionPaneOwnerWorkspaceId = useCallback(
    (session: AiVaultSession) =>
      findAiVaultSessionPaneOwnerWorkspaceIdInIndex(getOriginalPaneIndex(), session),
    [getOriginalPaneIndex]
  )

  const jumpToOriginalPane = useCallback(
    async function jumpToOriginalPane(session: AiVaultSession): Promise<boolean> {
      if (
        session.structuredSession &&
        isBotGroupMemberSession(session.structuredSession.sessionId)
      ) {
        return activateAiVaultStructuredSession(session)
      }
      if (session.structuredSession && isStructuredSessionOpen(session)) {
        const result = await openDesktopStructuredSession(
          { kind: 'history', structuredSession: session.structuredSession, agent: session.agent },
          { retry: () => jumpToOriginalPane(session) }
        )
        if (result.kind !== 'opened') {
          return false
        }
        flashChatPaneRim(result.tab.id)
        return true
      }
      const target = findOriginalAiVaultSessionPane(useAppStore.getState(), session)
      if (!target) {
        toast.error(
          translate(
            'auto.components.right.sidebar.AiVaultPanel.originalPaneUnavailable',
            'Original pane is no longer available.'
          )
        )
        return false
      }

      if (!revealSessionWorkspace(target.worktreeId)) {
        return false
      }
      const state = useAppStore.getState()
      state.setActiveTabType('terminal', target.worktreeId)
      activateTabAndFocusPane(target.tabId, target.leafId, {
        flashFocusedPane: true,
        scrollToBottomIfOutputSinceLastView: true
      })
      return true
    },
    [isStructuredSessionOpen]
  )

  const closeOriginalPane = useCallback((session: AiVaultSession): boolean => {
    const state = useAppStore.getState()
    if (session.structuredSession) {
      const structuredTab = findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
        workspaceId: session.structuredSession.workspaceId,
        sessionId: session.structuredSession.sessionId
      })
      if (structuredTab) {
        state.closeUnifiedTab(structuredTab.id)
        return true
      }
    }
    const target = findOriginalAiVaultSessionPane(state, session)
    if (target) {
      state.closeTab(target.tabId)
      return true
    }
    if (session.openTab) {
      const tabs = state.tabsByWorktree[session.openTab.worktreeId] ?? []
      if (tabs.some((tab) => tab.id === session.openTab?.tabId)) {
        state.closeTab(session.openTab.tabId)
        return true
      }
    }
    toast.error(
      translate(
        'auto.components.right.sidebar.AiVaultPanel.originalPaneUnavailable',
        'Original pane is no longer available.'
      )
    )
    return false
  }, [])

  const jumpToWorktree = useCallback((worktreeId: string): void => {
    revealSessionWorkspace(worktreeId)
  }, [])

  return {
    getOriginalPaneTarget,
    getSessionLiveState,
    getSessionPaneOwnerWorkspaceId,
    isStructuredSessionOpen,
    jumpToOriginalPane,
    closeOriginalPane,
    jumpToWorktree
  }
}

function revealSessionWorkspace(workspaceId: string): boolean {
  const outcome = activateAndRevealWorkspaceWithOutcome(workspaceId)
  if (workspaceNavigationRequested(outcome)) {
    return 'opened' in outcome
  }
  // Folder activation explains a refusal itself once it resolves the folder; anything else is gone.
  const scope = parseWorkspaceKey(workspaceId)
  const reported =
    scope?.type === 'folder' &&
    findFolderWorkspaceOwner(useAppStore.getState(), scope.folderWorkspaceId) !== null
  if (!reported) {
    toast.error(
      scope?.type === 'folder'
        ? translate(
            'auto.components.right.sidebar.AiVaultPanel.folderWorkspaceUnavailable',
            'Folder workspace is no longer available.'
          )
        : translate(
            'auto.components.right.sidebar.AiVaultPanel.worktreeUnavailable',
            'Worktree is no longer available.'
          )
    )
  }
  return false
}

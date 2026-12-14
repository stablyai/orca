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
import type { AiVaultOriginalPaneTarget } from './ai-vault-original-pane'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  createLazyAiVaultOriginalPaneIndex,
  findAiVaultSessionLiveStateInIndex,
  findOriginalAiVaultSessionPaneInIndex,
  findResumableAiVaultSessionPaneCandidateInIndex
} from './ai-vault-original-pane-index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

export function useAiVaultOriginalPaneActions(): {
  getOriginalPaneTarget: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
  getSessionLiveState: (session: AiVaultSession) => AgentDotState | null
  isStructuredSessionOpen: (session: AiVaultSession) => boolean
  /** True when a pane provably runs the provider session, so Resume must not launch a duplicate. */
  resumeOpenSession: (session: AiVaultSession) => Promise<boolean>
  /** Settles false when the pane is gone and nothing was switched. */
  jumpToOriginalPane: (session: AiVaultSession) => Promise<boolean>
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
      unifiedTabsByWorktree: s.unifiedTabsByWorktree,
      terminalLayoutsByTabId: s.terminalLayoutsByTabId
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
      const target = findOriginalAiVaultSessionPaneInIndex(getOriginalPaneIndex(), session)
      if (!target) {
        toast.error(
          translate(
            'auto.components.right.sidebar.AiVaultPanel.originalPaneUnavailable',
            'Original pane is no longer available.'
          )
        )
        return false
      }

      return focusOriginalPaneTarget(target, session.executionHostId)
    },
    [getOriginalPaneIndex, isStructuredSessionOpen]
  )

  const resumeOpenSession = useCallback(
    async (session: AiVaultSession): Promise<boolean> => {
      const candidate = findResumableAiVaultSessionPaneCandidateInIndex(
        getOriginalPaneIndex(),
        session
      )
      if (!candidate) {
        return false
      }
      // A retained live row survives crashes and kills; only a proven running agent may suppress launch.
      if (
        candidate.liveEntry &&
        !(await livePaneIsRunningAgent(candidate.liveEntry, session.executionHostId))
      ) {
        return false
      }
      focusOriginalPaneTarget(candidate.target, session.executionHostId)
      return true
    },
    [getOriginalPaneIndex]
  )

  const jumpToWorktree = useCallback((worktreeId: string): void => {
    revealSessionWorkspace(worktreeId)
  }, [])

  return {
    getOriginalPaneTarget,
    getSessionLiveState,
    isStructuredSessionOpen,
    resumeOpenSession,
    jumpToOriginalPane,
    jumpToWorktree
  }
}

function focusOriginalPaneTarget(
  target: AiVaultOriginalPaneTarget,
  executionHostId: ExecutionHostId
): boolean {
  if (!revealSessionWorkspace(target.worktreeId, executionHostId)) {
    return false
  }
  const state = useAppStore.getState()
  state.setActiveTabType('terminal', target.worktreeId)
  activateTabAndFocusPane(target.tabId, target.leafId, {
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
  return true
}

const RUNNING_AGENT_PROBE_TIMEOUT_MS = 3000

async function livePaneIsRunningAgent(
  entry: { terminalHandle?: string },
  executionHostId: ExecutionHostId
): Promise<boolean> {
  const runtimeTarget = structuredAgentSessionTargetForHost(executionHostId)
  if (!entry.terminalHandle || !runtimeTarget) {
    return false
  }
  try {
    const { isRunningAgent } = await callRuntimeRpc<{ isRunningAgent: boolean }>(
      runtimeTarget,
      'terminal.isRunningAgent',
      { terminal: entry.terminalHandle },
      { timeoutMs: RUNNING_AGENT_PROBE_TIMEOUT_MS }
    )
    return isRunningAgent
  } catch {
    return false
  }
}

function revealSessionWorkspace(workspaceId: string, executionHostId?: ExecutionHostId): boolean {
  const outcome = activateAndRevealWorkspaceWithOutcome(
    workspaceId,
    executionHostId ? { executionHostId } : undefined
  )
  if (workspaceNavigationRequested(outcome)) {
    return 'opened' in outcome
  }
  // Folder activation explains a refusal itself once it resolves the folder; anything else is gone.
  const scope = parseWorkspaceKey(workspaceId)
  const reported =
    scope?.type === 'folder' &&
    findFolderWorkspaceOwner(useAppStore.getState(), scope.folderWorkspaceId, executionHostId) !==
      null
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

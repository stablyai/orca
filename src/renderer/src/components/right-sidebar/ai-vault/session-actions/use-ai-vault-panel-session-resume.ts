import { useCallback } from 'react'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { isAiVaultFolderWorkspaceId } from '@/lib/agent-session/resume/history/ai-vault-session-worktree-affordances'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectAgentLaunchRouteView } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { useChatProgramFactsVersion } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { recomputeOn } from '@/lib/recompute-on'
import {
  resolveAiVaultHistorySessionResumeState,
  resolveAiVaultSessionResumeActions,
  type AiVaultSessionResumeTargetState
} from '@/lib/agent-session/resume/history/ai-vault-session-resume'
import type { AiVaultResumeInChatEligibility } from './ai-vault-session-resume-in-chat'
import { resolveAiVaultHistoryRowResume } from './ai-vault-session-resume-in-chat-workspace'
import {
  useAiVaultSessionOwnerWorkspaces,
  useAiVaultSessionWorktreeResolver
} from '../session-list/ai-vault-session-worktree'
import { withAiVaultCurrentWorktreeStatus } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

export function useAiVaultPanelSessionResume(args: {
  sessions: readonly AiVaultSession[]
  repos: readonly Repo[]
  allWorktrees: readonly Worktree[]
  workspaceId: string | null
  resumeTargetState: AiVaultSessionResumeTargetState
  getSessionPaneOwnerWorkspaceId: (session: AiVaultSession) => string | null
}) {
  const { repos, allWorktrees, workspaceId, resumeTargetState, getSessionPaneOwnerWorkspaceId } =
    args
  // Folder workspaces also own sessions by cwd for resume and jump.
  const ownerWorkspaces = useAiVaultSessionOwnerWorkspaces(allWorktrees, resumeTargetState)
  const resolveSessionWorktree = useAiVaultSessionWorktreeResolver({
    repos,
    worktrees: ownerWorkspaces
  })
  // Stamp current per row to preserve the cached ownership resolver across streaming batches.
  const resolveWorktreeInfo = useCallback(
    (session: AiVaultSession, paneOwnerWorkspaceId: string | null) =>
      withAiVaultCurrentWorktreeStatus(
        resolveSessionWorktree(session, paneOwnerWorkspaceId),
        workspaceId
      ),
    [workspaceId, resolveSessionWorktree]
  )
  const getSessionWorktreeInfo = useCallback(
    (session: AiVaultSession) =>
      resolveWorktreeInfo(session, getSessionPaneOwnerWorkspaceId(session)),
    [resolveWorktreeInfo, getSessionPaneOwnerWorkspaceId]
  )
  const getSessionRowResumeArgs = useCallback(
    (session: AiVaultSession) => {
      const paneOwnerWorkspaceId = getSessionPaneOwnerWorkspaceId(session)
      return {
        session,
        worktreeInfo: resolveWorktreeInfo(session, paneOwnerWorkspaceId),
        activeWorktreeId: workspaceId,
        worktrees: ownerWorkspaces,
        repos,
        targetState: resumeTargetState,
        paneOwnerWorkspaceId
      }
    },
    [
      workspaceId,
      resolveWorktreeInfo,
      ownerWorkspaces,
      repos,
      resumeTargetState,
      getSessionPaneOwnerWorkspaceId
    ]
  )
  const t = useTranslate()
  const worktreesByRepo = selectWorktreesByRepo(resumeTargetState)
  const describeDestination = useCallback(
    (session: AiVaultSession, id: string | null) => {
      if (
        !id ||
        session.structuredSession ||
        isAiVaultFolderWorkspaceId(id) ||
        isFloatingWorkspaceId(id)
      ) {
        return undefined
      }
      const target = findIndexedWorktreeOwnerForHost(worktreesByRepo, id, session.executionHostId)
      const identity = target && getWorktreeGitIdentityDisplay(target)
      const branch =
        identity?.kind === 'branch'
          ? identity.branchName
          : (identity?.sidebarLabel ?? t('aiVault.branchUnavailable', 'Branch unavailable'))
      const path = session.cwd || target?.path || t('aiVault.pathUnavailable', 'Path unavailable')
      const label = !workspaceId
        ? t('auto.components.right.sidebar.AiVaultSessionDetails.worktree', 'Worktree')
        : id === workspaceId
          ? t(
              'auto.components.right.sidebar.AiVaultSessionWorktree.currentWorktree',
              'Current worktree'
            )
          : t('aiVault.otherWorktree', 'Other worktree')
      return `${label} · ${branch}\n${path}`
    },
    [worktreesByRepo, workspaceId, t]
  )
  const getSessionResumeState = useCallback(
    (session: AiVaultSession) => {
      const state = resolveAiVaultHistorySessionResumeState(getSessionRowResumeArgs(session))
      if (state.usesSessionWorktree) {
        state.destination = describeDestination(session, state.worktreeId)
      }
      return state
    },
    [getSessionRowResumeArgs, describeDestination]
  )
  const getSessionResumeActions = useCallback(
    (session: AiVaultSession) => {
      const actions = resolveAiVaultSessionResumeActions({
        ...getSessionRowResumeArgs(session),
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId
      })
      actions.worktree.destination = describeDestination(session, actions.worktree.worktreeId)
      return actions
    },
    [getSessionRowResumeArgs, describeDestination]
  )
  // Chat resume must preserve the session’s workspace: Claude finds transcripts through launch-cwd-derived paths.
  const launchRoute = useAppStoreWithHostStatuses(selectAgentLaunchRouteView)
  const chatProgramFactsVersion = useChatProgramFactsVersion()
  const getSessionResumeInChat = useCallback(
    (session: AiVaultSession): AiVaultResumeInChatEligibility =>
      // Eligibility reads the store and host agent caches outside its arguments; these track them.
      recomputeOn([launchRoute, chatProgramFactsVersion], () =>
        resolveAiVaultHistoryRowResume({
          ...getSessionRowResumeArgs(session),
          settings: launchRoute.settings
        })
      ).resumeInChat,
    [getSessionRowResumeArgs, launchRoute, chatProgramFactsVersion]
  )
  return {
    getSessionWorktreeInfo,
    getSessionResumeState,
    getSessionResumeActions,
    getSessionResumeInChat
  }
}

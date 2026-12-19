import { useCallback } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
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
} from './ai-vault-session-resume'
import type { AiVaultResumeInChatEligibility } from './ai-vault-session-resume-in-chat'
import { resolveAiVaultHistoryRowResume } from './ai-vault-session-resume-in-chat-workspace'
import {
  useAiVaultSessionOwnerWorkspaces,
  useAiVaultSessionWorktreeResolver
} from '../session-list/ai-vault-session-worktree'
import { withAiVaultCurrentWorktreeStatus } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

export function useAiVaultResumeTargetState() {
  return useAppStoreFields(
    ['projects', 'settings', 'folderWorkspaces', 'projectGroups', 'repos', 'worktreesByRepo'],
    useShallow((state) => ({
      projects: state.projects,
      settings: state.settings,
      folderWorkspaces: selectFolderWorkspaces(state),
      projectGroups: state.projectGroups,
      repos: state.repos,
      worktreesByRepo: selectWorktreesByRepo(state)
    }))
  )
}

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
  const getSessionResumeState = useCallback(
    (session: AiVaultSession) =>
      resolveAiVaultHistorySessionResumeState(getSessionRowResumeArgs(session)),
    [getSessionRowResumeArgs]
  )
  const getSessionResumeActions = useCallback(
    (session: AiVaultSession) =>
      resolveAiVaultSessionResumeActions({
        ...getSessionRowResumeArgs(session),
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId
      }),
    [getSessionRowResumeArgs]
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

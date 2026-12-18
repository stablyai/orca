import { useCallback } from 'react'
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
import {
  preferActiveWorktreeOnTiedOwnership,
  withAiVaultCurrentWorktreeStatus
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

export function useAiVaultPanelSessionResume(args: {
  sessions: readonly AiVaultSession[]
  repos: readonly Repo[]
  allWorktrees: readonly Worktree[]
  workspaceId: string | null
  resumeTargetState: AiVaultSessionResumeTargetState
}) {
  const { repos, allWorktrees, workspaceId, resumeTargetState } = args
  // Folder workspaces also own sessions by cwd for resume and jump.
  const ownerWorkspaces = useAiVaultSessionOwnerWorkspaces(allWorktrees, resumeTargetState)
  const resolveSessionWorktree = useAiVaultSessionWorktreeResolver({
    repos,
    worktrees: ownerWorkspaces
  })
  // Stamp current per row to preserve the cached ownership resolver across streaming batches.
  const getSessionWorktreeInfo = useCallback(
    (session: AiVaultSession) =>
      preferActiveWorktreeOnTiedOwnership({
        session,
        worktreeInfo: withAiVaultCurrentWorktreeStatus(
          resolveSessionWorktree(session),
          workspaceId
        ),
        activeWorktreeId: workspaceId,
        ownerWorkspaces,
        repos
      }),
    [workspaceId, resolveSessionWorktree, ownerWorkspaces, repos]
  )
  const getSessionRowResumeArgs = useCallback(
    (session: AiVaultSession) => {
      const baseWorktreeInfo = withAiVaultCurrentWorktreeStatus(
        resolveSessionWorktree(session),
        workspaceId
      )
      const worktreeInfo = preferActiveWorktreeOnTiedOwnership({
        session,
        worktreeInfo: baseWorktreeInfo,
        activeWorktreeId: workspaceId,
        ownerWorkspaces,
        repos
      })
      return {
        session,
        worktreeInfo,
        ownershipFallbackWorktreeInfo:
          worktreeInfo?.worktreeId !== baseWorktreeInfo?.worktreeId ? baseWorktreeInfo : null,
        activeWorktreeId: workspaceId,
        worktrees: ownerWorkspaces,
        repos,
        targetState: resumeTargetState
      }
    },
    [workspaceId, resolveSessionWorktree, ownerWorkspaces, repos, resumeTargetState]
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

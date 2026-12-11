import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/index'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { selectAiVaultPanelWorkspace } from '@/components/right-sidebar/ai-vault/scope/ai-vault-panel-workspace'
import { useAiVaultExecutionHostScope } from '@/components/right-sidebar/ai-vault/scope/ai-vault-host-scope'
import { useAiVaultSessionRefresh } from '@/components/right-sidebar/ai-vault/scanning/ai-vault-session-refresh'
import { DEFAULT_AI_VAULT_SESSION_LIMIT } from '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-limit'
import { deriveAiVaultWorkspaceScopePaths } from '../../../../../shared/ai-vault/scanning/ai-vault-scope-paths'
import { filterAiVaultSessions } from '../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  AI_VAULT_AGENTS,
  type AiVaultSession
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'

/** Newest first: the workspace's earlier chats with something in them, read from Session History with the sidebar's Workspace scope so
 *  both share one scan and its cache. */
export function useNativeChatWorkspaceTranscripts(worktreeId: string): readonly AiVaultSession[] {
  const worktree = useAppStore(
    (state) => selectAiVaultPanelWorkspace(state, { worktreeId }).worktree
  )
  const allWorktrees = useAllWorktrees()
  const resumeTargetState = useAppStore(
    useShallow((state) => ({
      projects: state.projects,
      settings: state.settings,
      folderWorkspaces: selectFolderWorkspaces(state),
      projectGroups: state.projectGroups,
      repos: state.repos,
      worktreesByRepo: selectWorktreesByRepo(state)
    }))
  )
  const { executionHostScope } = useAiVaultExecutionHostScope({
    activeWorktreeId: worktreeId,
    resumeTargetState
  })
  const scopePaths = useMemo(
    () => deriveAiVaultWorkspaceScopePaths(worktree ?? null, allWorktrees),
    [worktree, allWorktrees]
  )
  const { sessions } = useAiVaultSessionRefresh(
    scopePaths,
    executionHostScope,
    DEFAULT_AI_VAULT_SESSION_LIMIT,
    true
  )
  return useMemo(
    () =>
      scopePaths.length === 0
        ? []
        : filterAiVaultSessions(sessions, {
            query: '',
            agents: AI_VAULT_AGENTS,
            scope: 'workspace',
            sort: 'updated',
            activeWorktreePaths: scopePaths,
            // Also leaves out this chat's own row, which has no turns yet.
            hideEmptySessions: true
          }).filter((session) => session.subagent === null),
    [scopePaths, sessions]
  )
}

import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { selectAiVaultPanelWorkspace } from '@/components/right-sidebar/ai-vault/scope/ai-vault-panel-workspace'
import { useAiVaultSessionRefresh } from '@/components/right-sidebar/ai-vault/scanning/ai-vault-session-refresh'
import { DEFAULT_AI_VAULT_SESSION_LIMIT } from '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-limit'
import type { BotChatHome } from '../../bots/bot-workspace'
import { deriveAiVaultWorkspaceScopePaths } from '../../../../../shared/ai-vault/scanning/ai-vault-scope-paths'
import { filterAiVaultSessions } from '../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { getAiVaultResumeWorkspaceExecutionHostId } from '../../../../../shared/ai-vault/resume/ai-vault-resume-target'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  normalizeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  AI_VAULT_AGENTS,
  type AiVaultSession
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'

/** Newest first: the workspace's earlier chats with something in them, read from Session History with the sidebar's Workspace scope so
 *  both share one scan and its cache. */
export function useNativeChatWorkspaceTranscripts(home: BotChatHome): readonly AiVaultSession[] {
  const { worktreeId } = home
  // Worktree ids repeat across hosts, so a chat on a paired server looks its workspace up on that server.
  const chatHost =
    home.target.kind === 'environment' ? getRuntimeTargetHostId(home.target) : undefined
  const worktree = useAppStore(
    (state) =>
      selectAiVaultPanelWorkspace(state, { worktreeId, executionHostId: chatHost }).worktree
  )
  // The host of that workspace (an SSH worktree's own host), not of the first row sharing its id. The row
  // was looked up on the chat's host, so it answers first; for a folder the record lookup is by id alone.
  const workspaceHost = useAppStore(
    (state) =>
      normalizeExecutionHostId(worktree?.hostId) ??
      getAiVaultResumeWorkspaceExecutionHostId(
        {
          folderWorkspaces: selectFolderWorkspaces(state),
          projectGroups: state.projectGroups,
          repos: state.repos,
          findWorktree: () => worktree ?? undefined
        },
        worktreeId
      )
  )
  const allWorktrees = useAllWorktrees()
  const scopePaths = useMemo(
    () => deriveAiVaultWorkspaceScopePaths(worktree ?? null, allWorktrees),
    [worktree, allWorktrees]
  )
  // An unknown host widens to all hosts, as the sidebar does, rather than claiming none ran here.
  const { sessions, scopePending } = useAiVaultSessionRefresh(
    scopePaths,
    workspaceHost ?? ALL_EXECUTION_HOSTS_SCOPE,
    DEFAULT_AI_VAULT_SESSION_LIMIT,
    true
  )
  return useMemo(
    () =>
      // With no host to filter by, a list kept from another workspace waits for this one's scan.
      scopePaths.length === 0 || (workspaceHost === null && scopePending)
        ? []
        : filterAiVaultSessions(sessions, {
            query: '',
            agents: AI_VAULT_AGENTS,
            scope: 'workspace',
            sort: 'updated',
            activeWorktreePaths: scopePaths,
            // Also leaves out this chat's own row, which has no turns yet.
            hideEmptySessions: true
          }).filter(
            (session) =>
              session.subagent === null &&
              // A list kept from the previous host while this one's scan runs must not offer its chats.
              (workspaceHost === null || session.executionHostId === workspaceHost)
          ),
    [scopePaths, scopePending, sessions, workspaceHost]
  )
}

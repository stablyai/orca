import { useMemo } from 'react'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { appStoreActions } from '@/store/actions'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { workspaceKindForWorktreeId } from '../../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'

/** Opens the cloud session dialog, or undefined where Claude or a Git repository is missing. */
export function useClaudeCloudSessionAction({
  offered,
  worktreeId,
  groupId,
  agentMenu
}: {
  offered: boolean
  worktreeId: string
  groupId: string
  agentMenu: NewTabAgentMenuModel
}): (() => void) | undefined {
  const inWorktree = offered && workspaceKindForWorktreeId(worktreeId) === 'git-worktree'
  const repo = useRepoById(inWorktree ? getRepoIdFromWorktreeId(worktreeId) : null)
  const available =
    repo != null &&
    isGitRepoKind(repo) &&
    agentMenu.state === 'settled' &&
    agentMenu.detection.detectedIds?.includes('claude') === true &&
    // Rows leave out agents turned off in Settings.
    agentMenu.rows.some((row) => row.agent === 'claude')
  return useMemo(
    () =>
      available
        ? () => appStoreActions.openModal('claude-cloud-session', { worktreeId, groupId })
        : undefined,
    [available, groupId, worktreeId]
  )
}

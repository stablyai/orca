import { useMemo } from 'react'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FloatingSessionOwnerWorkspace } from '@/lib/agent-session/resume/history/ai-vault-session-resume'
import { createAiVaultSessionWorktreeResolver } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import {
  deriveAiVaultWorkspaceScopeOwner,
  type AiVaultWorkspaceScopeOwner
} from '../../../../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'

/** Git, then folder, then floating rows: the stable sort gives equal-path ties to the first. */
export function aiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly FolderWorkspace[],
  floatingWorkspace: FloatingSessionOwnerWorkspace | null
): readonly Worktree[] {
  return folderWorkspaces.length === 0 && !floatingWorkspace
    ? worktrees
    : [
        ...worktrees,
        ...folderWorkspaces.map(folderWorkspaceToWorktree),
        ...(floatingWorkspace ? [floatingWorkspace] : [])
      ]
}

export function useAiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  {
    folderWorkspaces,
    floatingWorkspace = null
  }: {
    folderWorkspaces: readonly FolderWorkspace[]
    floatingWorkspace?: FloatingSessionOwnerWorkspace | null
  }
): readonly Worktree[] {
  return useMemo(
    () => aiVaultSessionOwnerWorkspaces(worktrees, folderWorkspaces, floatingWorkspace),
    [floatingWorkspace, folderWorkspaces, worktrees]
  )
}

export function useAiVaultWorkspaceScopeOwner(
  activeWorktree: Worktree | null,
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly FolderWorkspace[]
): AiVaultWorkspaceScopeOwner | null {
  const ownerWorkspaces = useAiVaultSessionOwnerWorkspaces(worktrees, { folderWorkspaces })
  return useMemo(
    () => deriveAiVaultWorkspaceScopeOwner(activeWorktree, ownerWorkspaces),
    [activeWorktree, ownerWorkspaces]
  )
}

export function useAiVaultSessionWorktreeResolver({
  repos = [],
  worktrees
}: {
  repos?: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  worktrees: readonly Worktree[]
}): ReturnType<typeof createAiVaultSessionWorktreeResolver> {
  return useMemo(
    () => createAiVaultSessionWorktreeResolver({ repos, worktrees }),
    [repos, worktrees]
  )
}

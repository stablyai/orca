import { useMemo } from 'react'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  buildAiVaultSessionWorktreeMap,
  createAiVaultSessionWorktreeResolver,
  type AiVaultSessionWorktreeInfo
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import {
  deriveAiVaultWorkspaceScopeOwner,
  type AiVaultWorkspaceScopeOwner
} from '../../../../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'

import './ai-vault-session-worktree-affordances'

/** Include worktrees and folder: rows; put git first to win equal-path ties in the stable sort. */
export function aiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly FolderWorkspace[]
): readonly Worktree[] {
  return folderWorkspaces.length === 0
    ? worktrees
    : [...worktrees, ...folderWorkspaces.map(folderWorkspaceToWorktree)]
}

export function useAiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  { folderWorkspaces }: { folderWorkspaces: readonly FolderWorkspace[] }
): readonly Worktree[] {
  return useMemo(
    () => aiVaultSessionOwnerWorkspaces(worktrees, folderWorkspaces),
    [folderWorkspaces, worktrees]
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
}): (session: AiVaultSession) => AiVaultSessionWorktreeInfo | null {
  return useMemo(
    () => createAiVaultSessionWorktreeResolver({ repos, worktrees }),
    [repos, worktrees]
  )
}

/** Keep active-worktree state out of this map; callers stamp current per row to avoid rebuilding candidates × sessions. */
export function useAiVaultSessionWorktreeMap({
  sessions,
  repos = [],
  worktrees
}: {
  sessions: readonly AiVaultSession[]
  repos?: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  worktrees: readonly Worktree[]
}): ReadonlyMap<string, AiVaultSessionWorktreeInfo> {
  return useMemo(
    () => buildAiVaultSessionWorktreeMap({ sessions, repos, worktrees }),
    [repos, sessions, worktrees]
  )
}

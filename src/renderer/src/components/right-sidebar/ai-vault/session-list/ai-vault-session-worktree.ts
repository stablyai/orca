import { useMemo } from 'react'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import {
  folderWorkspaceToWorktree,
  getFolderWorkspaceWorktree
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { resolveAiVaultFolderRowHostId } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-target'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  buildAiVaultSessionWorktreeMap,
  createAiVaultSessionWorktreeResolver,
  type AiVaultSessionWorktreeInfo
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

import './ai-vault-session-worktree-affordances'

type FolderWorkspaceProjectGroup = Pick<ProjectGroup, 'id' | 'executionHostId' | 'connectionId'>

/** Include worktrees and folder: rows; put git first to win equal-path ties in the stable sort.
 *  Folder rows inherit their host from the project group, matching resume target validation. */
export function aiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups?: readonly FolderWorkspaceProjectGroup[]
): readonly Worktree[] {
  if (folderWorkspaces.length === 0) {
    return worktrees
  }
  return [
    ...worktrees,
    ...folderWorkspaces.map((workspace) => {
      const group = projectGroups?.find((candidate) => candidate.id === workspace.projectGroupId)
      const hostId = resolveAiVaultFolderRowHostId(workspace, group)
      return hostId
        ? getFolderWorkspaceWorktree(workspace, {
            hostId,
            connectionId: workspace.connectionId ?? group?.connectionId ?? null
          })
        : folderWorkspaceToWorktree(workspace)
    })
  ]
}

export function useAiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  {
    folderWorkspaces,
    projectGroups
  }: {
    folderWorkspaces: readonly FolderWorkspace[]
    projectGroups?: readonly FolderWorkspaceProjectGroup[]
  }
): readonly Worktree[] {
  return useMemo(
    () => aiVaultSessionOwnerWorkspaces(worktrees, folderWorkspaces, projectGroups),
    [folderWorkspaces, projectGroups, worktrees]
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

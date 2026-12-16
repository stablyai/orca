import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

import type { ProjectHostSetupProjection } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'

import type { AiVaultSessionProject } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'

export type AiVaultProjectContext = {
  activeProjectKey: string | null
  activeRepoId: string | null
  projectLabelByKey: Map<string, string>
  sessionProjectById: Map<string, AiVaultSessionProject>
}

export type ProjectResolverArgs = {
  folderWorkspaces?: readonly FolderWorkspace[]
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  projectHostSetupProjection: ProjectHostSetupProjection
  activeRepo: Repo | null
  activeWorktree: Worktree | null
  sessions: readonly AiVaultSession[]
  settings?: Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'>
}

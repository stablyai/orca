import type { FirstWorkBranchRenameEvent } from './first-work-branch-rename-event'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { getConfiguredBranchPrefix } from '../../workspaces/creation/worktree-branch-name'
import type { resolveCommitMessageSettings as resolveTextGenerationParams } from '../../text-generation/commit-message-text-generation'
import type { AgentGenerationFailureOutput } from '../../text-generation/failures/agent-failure-output'
import type { GenerationTargetDeps } from './first-work-generation-target'
import type { FirstWorkAttemptDeps } from './first-work-rename-attempts'

export type FirstWorkTaskFolder = { root: string; members: readonly TaskFolderMemberCheckout[] }

export type FirstWorkBranchRenameDeps = FirstWorkAttemptDeps &
  GenerationTargetDeps & {
    getSettings: () => Parameters<typeof resolveTextGenerationParams>[0] &
      Parameters<typeof getConfiguredBranchPrefix>[0] &
      Partial<Pick<GlobalSettings, 'autoRenameBranchFromWork'>>
    getRepo: (repoId: string) => Repo | undefined
    getCurrentDisplayName: (worktreeId: string) => string | undefined
    getFolderProject?: (worktreeId: string) => Repo | undefined
    getFolderRenameMeta?: (id: string) => WorktreeMeta | undefined
    setFolderRenameSource?: (id: string, source: WorktreeMeta['folderRenameSource']) => void
    resumeFolderRename?: (
      worktreeId: string,
      incarnation: string,
      terminalPrompt?: string
    ) => Promise<unknown> | undefined
    getFolderWorkspacePath?: (worktreeId: string) => string | undefined
    isFolderWorkspaceWslMoveBlocked?: (worktreeId: string) => boolean
    isPendingFirstAgentMessageRename?: (worktreeId: string) => boolean
    /** Require Orca creation provenance before renaming a branch. */
    canRenameOrcaCreatedBranch: (worktreeId: string) => boolean
    /**
     * A name the user picked wins; `replaces` is Orca's own earlier title. `branchPending` keeps any
     * naming error saved until the branch rename lands.
     */
    setDisplayName: (
      worktreeId: string,
      displayName: string,
      options?: { replaces?: string; branchPending?: boolean }
    ) => void
    /** Multi-repo Task Folder checkouts; companions on the generated branch follow its rename. */
    getTaskFolder: (worktreeId: string) => FirstWorkTaskFolder | undefined
    setTaskFolderMembers: (worktreeId: string, members: TaskFolderMemberCheckout[]) => void
    /** Best-effort local folder alignment after the branch rename. */
    renameWorktreeFolder?: (worktreeId: string, newLeaf: string) => Promise<boolean>
    /** Null clears the badge; failureOutput supplies bounded local diagnostics. */
    setRenameError: (
      worktreeId: string,
      error: string | null,
      failureOutput?: AgentGenerationFailureOutput | null
    ) => void
    resolveWorktreeIdForTab: (
      tabId: string,
      event: FirstWorkBranchRenameEvent,
      allowScan?: boolean
    ) => string | undefined
    onRenamed: (repoId: string) => void
  }

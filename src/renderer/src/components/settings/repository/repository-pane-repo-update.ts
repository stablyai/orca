import type { GhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import type { RewindCheckpointsProjectOverride } from '#shared/native-chat/settings/native-chat-rewind-checkpoints'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'

/** Repo fields the settings pane edits; `null` clears a field across the host transport. */
export type RepositoryPaneRepoUpdate = Omit<
  Partial<Repo>,
  | 'sourceControlAi'
  | 'externalWorktreeVisibility'
  | 'ghAccount'
  | 'workspaceCleanupPolicy'
  | 'browserProfileId'
  | 'rewindCheckpoints'
> &
  HookSettingsChange & {
    sourceControlAi?: Repo['sourceControlAi'] | null
    externalWorktreeVisibility?: Repo['externalWorktreeVisibility'] | null
    ghAccount?: GhAccountBinding | null
    workspaceCleanupPolicy?: Repo['workspaceCleanupPolicy'] | null
    browserProfileId?: string | null
    rewindCheckpoints?: RewindCheckpointsProjectOverride | null
  }

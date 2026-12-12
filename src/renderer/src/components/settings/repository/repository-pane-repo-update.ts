import type {
  AgentAccountPinUpdates,
  RepoAgentAccountField
} from '../../../../../shared/agent-accounts/agent-account-pin'
import type { GhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import type { Repo } from '../../../../../shared/repository/repo-types'

/** Repo fields the settings pane edits; `null` clears a field across the host transport. */
export type RepositoryPaneRepoUpdate = Omit<
  Partial<Repo>,
  | 'sourceControlAi'
  | 'externalWorktreeVisibility'
  | 'ghAccount'
  | 'workspaceCleanupPolicy'
  | 'browserProfileId'
  | RepoAgentAccountField
> &
  AgentAccountPinUpdates & {
    sourceControlAi?: Repo['sourceControlAi'] | null
    externalWorktreeVisibility?: Repo['externalWorktreeVisibility'] | null
    ghAccount?: GhAccountBinding | null
    workspaceCleanupPolicy?: Repo['workspaceCleanupPolicy'] | null
    browserProfileId?: string | null
  }

import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RepoCommandKind } from '../../../../../shared/workspace-setup/repo-command-kind'
import type { WorkspaceLinkedItem } from '../../../../../shared/worktree/types'

export type WorktreeCreationHookPreparation = {
  executionHostId?: ExecutionHostId
  confirmVmRecipe?: boolean
  issueCommand?: {
    provider: WorkspaceLinkedItem['provider'] | null
    issueNumber: number
    artifactUrl: string | null
  }
  /** Replaces the plain linked-URL draft with the repo's template for this kind. */
  draftTemplate?: { kind: RepoCommandKind; number: number; artifactUrl: string }
}

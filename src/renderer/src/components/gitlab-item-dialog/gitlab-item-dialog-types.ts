import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'

export type GitLabItemDialogProps = {
  item: GitLabWorkItem | null
  repoPath: string | null
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  onClose: () => void
  /** Runs after each attempted change, even if the dialog was closed in the meantime. */
  onItemChanged: () => void
  hasAttachedWorkspace?: boolean
  onOpenOrCreateWorkspace?: (item: GitLabWorkItem) => void
}

export type GitLabDialogRepoSelector = {
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  repoOwnerExecutionHostId?: string
}

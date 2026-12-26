import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitHubItemOpenAct } from '@/lib/work-items/github/github-item-open-act'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type {
  GitHubWorkItemProjectOrigin,
  ItemDialogTab
} from '@/components/github/github-work-item-identity'

export type GitHubItemDialogProjectOrigin = GitHubWorkItemProjectOrigin

export type GitHubWorkItemDetailsArgs = {
  workItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  initialTab?: ItemDialogTab
  projectOrigin?: GitHubItemDialogProjectOrigin
  onRefreshAccepted?: (item: GitHubWorkItem) => void
  onReviewRequestsChange?: (
    itemKey: { id: string; repoId: string; repoHostId: ExecutionHostId | undefined },
    reviewRequests: GitHubAssignableUser[]
  ) => void
  /** A dialog (not the PR page): its user's open act may start a stopped WSL distro. */
  wakeOnOpen?: boolean
  /** The user's open act that showed this item; each new act wakes once. */
  openAct?: GitHubItemOpenAct
}

export type GitHubItemDialogProps = {
  workItem: GitHubWorkItem | null
  repoPath: string | null
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  initialTab?: ItemDialogTab
  backLabel?: string
  /** `owner/repo` named beside the number, for a list that mixes repos. */
  repoLabel?: string | null
  onUse: (item: GitHubWorkItem) => void
  onReviewRequestsChange?: (
    itemKey: { id: string; repoId: string; repoHostId: ExecutionHostId | undefined },
    reviewRequests: GitHubAssignableUser[]
  ) => void
  onClose: () => void
  /** Optional Project-origin context; when set, edits route via slug-addressed IPCs against the row's repo (slug routing wins for writes). */
  projectOrigin?: GitHubItemDialogProjectOrigin
  /** The user's open act that showed this item; its read may start a stopped WSL distro. */
  openAct?: GitHubItemOpenAct
}

export type GitHubItemDialogEditSectionProps = {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubItemDialogProjectOrigin | undefined
  localState: GitHubWorkItem['state']
  localLabels: string[]
  onStateChange: (state: GitHubWorkItem['state']) => void
  onLabelsChange: (labels: string[]) => void
  /** Invalidate the parent’s detail cache after mutation so reopening cannot show stale data during FRESH_MS. */
  onMutated: () => void
  acceptedRefresh?: number
  /** Undefined while the item's assignees are still unknown. */
  assignees?: string[]
  onUse: (item: GitHubWorkItem) => void
  onOpenOrUse?: (item: GitHubWorkItem) => void
  attachedWorkspaceLabel?: string | null
  /** `horizontal`: compact pill strip for the non-issue drawer/header; `top-columns`: labeled columns above the issue page body. */
  layout?: 'horizontal' | 'top-columns'
}

import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { IssueInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type {
  Worktree,
  WorkspaceAttachment,
  AutomationWorkspaceProvenance,
  CliWorkspaceProvenance
} from '../../../../../../shared/worktree/types'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import type { WorktreeCardDetailsHoverControl } from '../details/worktree-card-details-hover-state'
import type { WorkspaceReferenceDetailsMap } from '@/lib/workspace/references/workspace-reference-details'
import type { Repo } from '#shared/repository/repo-types'
import type { Bot } from '../../../../../../shared/bot-types'
import type { AutoNameFailure } from '../identity/use-auto-name-failure'

export type WorktreeCardIssueDisplay =
  | IssueInfo
  | {
      number: number
      title: string
      state?: IssueInfo['state']
      url?: string
      labels?: string[]
    }

export type WorktreeCardLinearIssueDisplay = {
  identifier: string
  title: string
  url?: string
  stateName?: string
  stateType?: string
  labels?: string[]
}

export type WorktreeCardJiraIssueDisplay = {
  identifier: string
  title: string
  url: string
}

export type WorktreeCardActiveWorkerDisplay = {
  count: number
  taskTitle?: string
  displayName?: string
}

export type WorktreeCardMetaBadgesProps = {
  referenceItems?: readonly WorkspaceAttachment[]
  referenceDetails?: WorkspaceReferenceDetailsMap
  linkedItemCount?: number
  issue: WorktreeCardIssueDisplay | null
  linearIssue: WorktreeCardLinearIssueDisplay | null
  jiraIssue?: WorktreeCardJiraIssueDisplay | null
  review: WorktreeCardPrDisplay | null
  comment: string | null
  automationProvenance?: AutomationWorkspaceProvenance | null
  cliProvenance?: CliWorkspaceProvenance | null
  /** The bot whose worker made the workspace. */
  bot?: Pick<Bot, 'id' | 'name' | 'avatar' | 'hostId'> | null
  /** Present when an active dispatched orchestration worker is currently running inside this worktree. */
  activeWorker?: WorktreeCardActiveWorkerDisplay | boolean | null
}

export type WorktreeCardMetaBadgesRootProps = WorktreeCardMetaBadgesProps &
  React.HTMLAttributes<HTMLDivElement> & {
    /** Wraps a lone Linear icon, e.g. in its details hover. */
    wrapLinear?: (
      badge: React.ReactElement<React.HTMLAttributes<HTMLElement>>,
      item: WorkspaceAttachment | null
    ) => React.ReactNode
    /** Wraps a task reference stack (e.g. multiple Linear/Jira/GitHub issues) in its details hover. */
    wrapTaskStack?: (
      badge: React.ReactElement<React.HTMLAttributes<HTMLElement>>
    ) => React.ReactNode
  }

export type WorktreeCardDetailsHoverProps = WorktreeCardMetaBadgesProps & {
  workspace?: Worktree
  repo?: Repo
  onManageLinks?: (event: React.MouseEvent) => void
  children: React.ReactElement
  branchName?: string
  workspaceTitle?: string
  /** The tab the card stands for, whose name is the title. */
  titleTab?: Tab
  /** Lines between the title and the branch. */
  identityNotes?: readonly string[]
  /** The name a rename starts from, when the title shows something else. */
  renameFrom?: string
  identityOrder?: 'workspace-first' | 'branch-first'
  workspaceTitleRenameDisabled?: boolean
  /** Its own section under the identity; shown in whichever card the row has. */
  autoNameFailure?: AutoNameFailure | null
  detailsAfter?: React.ReactNode
  openDelay?: number
  closeDelay?: number
  onRenameWorkspaceTitle?: (displayName: string) => Promise<void> | void
  onWorkspaceTitleEditingChange?: (editing: boolean) => void
  onEditIssue?: (event: React.MouseEvent) => void
  onEditComment?: (event: React.MouseEvent) => void
  onOpenGitHubIssueInOrca?: (event: React.MouseEvent) => void
  onOpenIssueInBrowser?: (url: string) => void
  onOpenLinearIssueInOrca?: (event: React.MouseEvent) => void
  onOpenReviewInOrca?: (event: React.MouseEvent, review?: WorktreeCardPrDisplay) => void
  onOpenReviewInBrowser?: (url: string) => void
  onUnlinkReview?: (item?: WorkspaceAttachment) => void
  onOpenAutomation?: (event: React.MouseEvent) => void
  onOpenAutomationRun?: (event: React.MouseEvent) => void
  hoverControl?: WorktreeCardDetailsHoverControl
  /** False shows only the given review or task; 'reviews' or 'tasks' filters the linked-item list. */
  linkedItems?: boolean | 'reviews' | 'tasks'
}

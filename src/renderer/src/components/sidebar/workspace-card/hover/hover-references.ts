import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getWorkspaceAttachments,
  workspaceAttachmentReferenceLabel
} from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import type { Translate } from '@/i18n/use-translate'
import {
  isWorkspaceRepositoryAttachment,
  workspaceAttachmentProviderLabel
} from '../metadata/worktree-attachment-editing'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import { getCardTasks } from '../review/WorktreeCardTaskDetailSection'
import { getWorkspaceAttachmentSourceLabel } from '../review/workspace-attachment-source-label'
import {
  getLiveReviewRow,
  getUnstoredLiveReviewRow,
  getWorkspaceLinkedItemRows,
  type WorkspaceLinkedItemRow
} from '../review/workspace-hover-attachments'
import {
  getIssueTaskState,
  getLinearTaskState,
  type WorktreeTaskState
} from '../review/worktree-task-state'
import { isSameName } from './hover-agent-lines'

export type HoverReferenceSource = Pick<
  WorktreeCardDetailsHoverProps,
  'referenceDetails' | 'review' | 'issue' | 'linearIssue' | 'jiraIssue'
> & {
  workspace?: Worktree
  /** The workspace's whole list of links, rather than only the review and tasks given. */
  showAttachmentCollection: boolean
  linkedItemsFilter?: 'reviews' | 'tasks'
}

/** The card's pull requests, then its issues. */
export function getHoverReferenceRows(source: HoverReferenceSource): WorkspaceLinkedItemRow[] {
  const { workspace, review, issue, linearIssue, jiraIssue, referenceDetails } = source
  if (!source.showAttachmentCollection || !workspace) {
    const reviewRow = review && getLiveReviewRow(review)
    const tasks = getCardTasks(issue, linearIssue, jiraIssue).map(
      ({ item, title }): WorkspaceLinkedItemRow => ({
        item: { ...item, title },
        key: getWorkspaceAttachmentKey(item),
        url: item.url,
        detail: undefined,
        live: null,
        liveTask:
          item.provider === 'jira'
            ? null
            : ((item.provider === 'linear' ? linearIssue : issue) ?? null)
      })
    )
    return reviewRow ? [reviewRow, ...tasks] : tasks
  }
  const linked = getWorkspaceLinkedItemRows(workspace, source, referenceDetails)
  const live = getUnstoredLiveReviewRow(
    getWorkspaceAttachments(workspace),
    review,
    referenceDetails
  )
  const reviews = linked.filter((row) => row.item.type !== 'issue')
  return [
    ...(source.linkedItemsFilter === 'tasks' ? [] : live ? [live, ...reviews] : reviews),
    ...(source.linkedItemsFilter === 'reviews'
      ? []
      : linked.filter((row) => row.item.type === 'issue'))
  ]
}

export type HoverReferenceText = {
  /** Null when the card's title already says it, or nothing has loaded one. */
  title: string | null
  /** "#409", "!4", "ENG-128". */
  number: string
  /** What only some references need: another repository or provider, an unusual target branch. */
  facts: string[]
}

export function getHoverReferenceText(
  { item, detail, live }: WorkspaceLinkedItemRow,
  cardTitle: string | undefined,
  repo: Repo | undefined,
  t: Translate
): HoverReferenceText {
  const title = detail?.title || item.title || (live?.url ? live.title : '')
  const target = live && 'baseRefName' in live ? live.baseRefName : undefined
  const facts = [
    target && target !== 'main' && target !== 'master'
      ? t('workspace.links.reviewTarget', 'Target: {{branch}}', { branch: target })
      : null,
    item.provider === 'github' ? null : workspaceAttachmentProviderLabel(item),
    item.provider === 'linear' ||
    item.provider === 'jira' ||
    isWorkspaceRepositoryAttachment(item, repo)
      ? null
      : getWorkspaceAttachmentSourceLabel(item)
  ]
  return {
    title: title && !isSameName(title, cardTitle) ? title : null,
    number: workspaceAttachmentReferenceLabel(item, {
      pr: (number) => `#${number}`,
      mr: (number) => `!${number}`,
      issue: (number) => `#${number}`
    }),
    facts: facts.filter((fact) => fact !== null)
  }
}

export function getHoverTaskState(
  { item, detail, liveTask }: WorkspaceLinkedItemRow,
  t: Translate
): WorktreeTaskState | null {
  if (item.type !== 'issue') {
    return null
  }
  if (detail?.stateName) {
    return getLinearTaskState(detail.stateName, detail.stateType, t)
  }
  if (detail?.issueState) {
    return getIssueTaskState(detail.issueState, t)
  }
  return liveTask && 'identifier' in liveTask
    ? getLinearTaskState(liveTask.stateName, liveTask.stateType, t)
    : getIssueTaskState(liveTask?.state, t)
}

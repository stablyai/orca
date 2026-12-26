import { isTaskIntegrationVisible } from '../../../../../../shared/work-items/task-providers'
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
} from '@/lib/workspace/references/worktree-attachment-editing'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import { getCardTasks } from '../review/WorktreeCardTaskDetailSection'
import { getWorkspaceAttachmentSourceLabel } from '../review/workspace-attachment-source-label'
import {
  getLiveReviewRow,
  getUnstoredLiveReviewRow,
  getWorkspaceLinkedItemRows,
  isStoredLinkForReview,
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
  'integrationVisibility' | 'referenceDetails' | 'review' | 'issue' | 'linearIssue' | 'jiraIssue'
> & {
  workspace?: Worktree
  /** The workspace's whole list of links, rather than only the review and tasks given. */
  showAttachmentCollection: boolean
  linkedItemsFilter?: 'reviews' | 'tasks'
}

/** The card's pull requests, then its issues. */
function getReferenceRows(source: HoverReferenceSource): WorkspaceLinkedItemRow[] {
  const { workspace, review, issue, linearIssue, jiraIssue, referenceDetails } = source
  if (!source.showAttachmentCollection || !workspace) {
    const savedReview =
      review &&
      getWorkspaceAttachments(workspace ?? {}).find((item) =>
        isStoredLinkForReview(item, review, referenceDetails)
      )
    const reviewRow = review && getLiveReviewRow(review)
    const tasks = getCardTasks(issue, linearIssue, jiraIssue).map(
      ({ item, title }): WorkspaceLinkedItemRow => ({
        item: { ...item, title },
        key: getWorkspaceAttachmentKey(item),
        url: item.url,
        detail: referenceDetails?.[getWorkspaceAttachmentKey(item)],
        live: null,
        liveTask:
          item.provider === 'jira'
            ? null
            : ((item.provider === 'linear' ? linearIssue : issue) ?? null)
      })
    )
    const detail = savedReview
      ? referenceDetails?.[getWorkspaceAttachmentKey(savedReview)]
      : undefined
    return reviewRow ? [{ ...reviewRow, detail }, ...tasks] : tasks
  }
  const attachments = getWorkspaceAttachments(workspace).filter((item) =>
    isTaskIntegrationVisible(source.integrationVisibility, item.provider)
  )
  const linked = getWorkspaceLinkedItemRows(workspace, source, referenceDetails, attachments)
  const live = getUnstoredLiveReviewRow(attachments, review, referenceDetails)
  const reviews = linked.filter((row) => row.item.type !== 'issue')
  return [
    ...(source.linkedItemsFilter === 'tasks' ? [] : live ? [live, ...reviews] : reviews),
    ...(source.linkedItemsFilter === 'reviews'
      ? []
      : linked.filter((row) => row.item.type === 'issue'))
  ]
}

export type HoverReference = {
  row: WorkspaceLinkedItemRow
  /** Null until something has loaded one. */
  title: string | null
  /** The card's title already says it, so the line does not. */
  repeatsCard: boolean
  /** "#409", "!4", "ENG-128". */
  number: string
  /** What only some references need: another repository or provider, an unusual target branch. */
  facts: string[]
  /** Where it lives, only when another link would otherwise have the same name. */
  origin: string | null
  /** Its state is the last known one, not a current one. */
  stale: boolean
}

export function getHoverReferences(
  source: HoverReferenceSource & { repo?: Repo },
  { cardTitle, hostOff, t }: { cardTitle: string | undefined; hostOff: boolean; t: Translate }
): HoverReference[] {
  const references = getReferenceRows(source).map((row): HoverReference => {
    const { item, detail, live } = row
    const title = detail?.title || item.title || (live?.url ? live.title : '') || null
    const target = live && 'baseRefName' in live ? live.baseRefName : undefined
    const elsewhere =
      item.provider !== 'linear' &&
      item.provider !== 'jira' &&
      !isWorkspaceRepositoryAttachment({ ...item, url: row.url }, source.repo)
    const facts = [
      target && target !== 'main' && target !== 'master'
        ? t('workspace.links.reviewTarget', 'Target: {{branch}}', { branch: target })
        : null,
      item.provider === 'github' ? null : workspaceAttachmentProviderLabel(item),
      elsewhere ? getWorkspaceAttachmentSourceLabel({ ...item, url: row.url }) : null
    ]
    return {
      row,
      title,
      repeatsCard: isSameName(title, cardTitle),
      number: workspaceAttachmentReferenceLabel(item, {
        pr: (number) => `#${number}`,
        mr: (number) => `!${number}`,
        issue: (number) => `#${number}`
      }),
      facts: facts.filter((fact) => fact !== null),
      origin: null,
      stale: hostOff || detail?.stale === true
    }
  })
  const looks = ({ number, facts }: HoverReference): string => [number, ...facts].join('\0')
  const sounds = ({ row, number, title }: HoverReference): string =>
    [row.item.type, number, title].join('\0')
  return references.map((reference) => {
    const isShared = (key: (reference: HoverReference) => string): boolean =>
      references.filter((other) => key(other) === key(reference)).length > 1
    const { row, facts } = reference
    const origin = getWorkspaceAttachmentSourceLabel({ ...row.item, url: row.url })
    return {
      ...reference,
      origin: isShared(sounds) ? origin : null,
      facts: origin && !facts.includes(origin) && isShared(looks) ? [...facts, origin] : facts
    }
  })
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

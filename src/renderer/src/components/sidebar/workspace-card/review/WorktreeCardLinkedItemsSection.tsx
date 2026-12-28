import React from 'react'
import { GitPullRequest, Link2, ListTodo } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorkspaceAttachment, Worktree } from '../../../../../../shared/worktree/types'
import {
  workspaceAttachmentLabel,
  workspaceAttachmentProviderLabel
} from '@/lib/workspace/references/worktree-attachment-editing'
import { getWorkspaceAttachmentSourceLabel } from './workspace-attachment-source-label'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from '../details/WorktreeCardDetailSection'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import {
  getIssueTaskState,
  getLinearTaskState,
  type WorktreeTaskState
} from './worktree-task-state'
import { WorkspaceAttachmentOrigins } from './WorkspaceAttachmentOrigins'
import { WorktreeCardReferenceItem, WorktreeCardReferenceRow } from './WorktreeCardReferenceRow'
import { WorktreeCardTaskActions } from './WorktreeCardTaskDetailSection'
import type { WorktreeCardTaskActionHandlers } from './worktree-card-task-actions'
import type {
  WorkspaceReferenceDetails,
  WorkspaceReferenceDetailsMap
} from '@/lib/workspace/references/workspace-reference-details'
import {
  getUnstoredLiveReviewRow,
  getWorkspaceLinkedItemRows,
  type WorkspaceLinkedItemRow
} from './workspace-hover-attachments'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type {
  WorktreeCardIssueDisplay,
  WorktreeCardLinearIssueDisplay,
  WorktreeCardJiraIssueDisplay
} from '../metadata/worktree-card-meta-types'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

function getLinkedTaskState(
  detail: WorkspaceReferenceDetails | undefined,
  liveTask: WorkspaceLinkedItemRow['liveTask'],
  t?: Translate
): WorktreeTaskState | null {
  if (detail?.stateName) {
    return getLinearTaskState(detail.stateName, detail.stateType, t)
  }
  if (detail?.issueState) {
    return getIssueTaskState(detail.issueState, t)
  }
  if (liveTask && 'identifier' in liveTask) {
    return getLinearTaskState(liveTask.stateName, liveTask.stateType, t)
  }
  return getIssueTaskState(liveTask?.state, t)
}

export function WorktreeCardLinkedItemsSection({
  workspace,
  referenceDetails,
  review,
  issue,
  linearIssue,
  jiraIssue,
  stale = false,
  showItems,
  filter,
  onManage,
  onOpen,
  renderReviewLabels,
  renderReviewActions,
  taskMenu
}: {
  workspace?: Worktree
  referenceDetails?: WorkspaceReferenceDetailsMap
  review: WorktreeCardPrDisplay | null
  issue?: WorktreeCardIssueDisplay | null
  linearIssue?: WorktreeCardLinearIssueDisplay | null
  jiraIssue?: WorktreeCardJiraIssueDisplay | null
  /** Every state is the last known one, not only those read from an old cache. */
  stale?: boolean
  showItems: boolean
  filter?: 'reviews' | 'tasks'
  onManage?: (event: React.MouseEvent) => void
  onOpen?: (url: string, event: React.MouseEvent) => void
  taskMenu?: { actions: WorktreeCardTaskActionHandlers; onOpenChange: (open: boolean) => void }
  renderReviewLabels?: (item: WorkspaceAttachment) => React.ReactNode
  renderReviewActions?: (row: WorkspaceLinkedItemRow) => React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!workspace) {
    return null
  }
  const rows = getWorkspaceLinkedItemRows(
    workspace,
    { review, issue, linearIssue, jiraIssue },
    referenceDetails
  )
  // Why: the title shows the live review, so the list keeps it beside the stored links.
  const liveRow = showItems
    ? getUnstoredLiveReviewRow(getWorkspaceAttachments(workspace), review, referenceDetails)
    : null
  const reviewRows = rows.filter((row) => row.item.type !== 'issue')
  const groups = [
    ...(filter !== 'tasks'
      ? [
          {
            label: t('workspace.links.reviews', 'Reviews'),
            icon: <GitPullRequest className="size-3" />,
            rows: liveRow ? [liveRow, ...reviewRows] : reviewRows
          }
        ]
      : []),
    ...(filter !== 'reviews'
      ? [
          {
            label: t('workspace.links.tasks', 'Issues & tasks'),
            icon: <ListTodo className="size-3" />,
            rows: rows.filter((row) => row.item.type === 'issue')
          }
        ]
      : [])
  ].filter((group) => group.rows.length)
  if (!showItems && (rows.length > 0 || review || issue || linearIssue || jiraIssue || !onManage)) {
    return null
  }
  const open = (item: WorkspaceAttachment, event: React.MouseEvent): void => {
    event.stopPropagation()
    if (item.url) {
      if (onOpen) {
        onOpen(item.url, event)
      } else {
        event.preventDefault()
        openAppHttpLink(item.url, { worktreeId: workspace.id, event })
      }
    } else {
      event.preventDefault()
      onManage?.(event)
    }
  }
  return (
    <div className="space-y-2" data-workspace-hover-linked-items="">
      {showItems
        ? groups.map((group) => (
            <WorktreeCardDetailSection key={group.label}>
              <DetailHeader
                icon={group.icon}
                label={group.label}
                count={group.rows.length}
                onAddReference={onManage}
              />
              <WorktreeCardDetailSectionContent className="divide-y divide-border">
                {group.rows.map((row) => {
                  const { item, key, url, detail, live, liveTask } = row
                  const label = workspaceAttachmentLabel(item)
                  const source = getWorkspaceAttachmentSourceLabel(item)
                  return (
                    <WorktreeCardReferenceItem key={key} referenceKey={key}>
                      <WorktreeCardReferenceRow
                        review={live}
                        reviewLabels={
                          item.type === 'pr' ? renderReviewLabels?.({ ...item, url }) : null
                        }
                        kind={item.type}
                        title={detail?.title || item.title || (live?.url ? live.title : label)}
                        label={label}
                        provider={workspaceAttachmentProviderLabel(item)}
                        source={source}
                        stale={stale || detail?.stale}
                        taskState={
                          item.type === 'issue' ? getLinkedTaskState(detail, liveTask, t) : null
                        }
                        labels={liveTask?.labels}
                        url={url}
                        onOpen={(url, event) => open({ ...item, url }, event)}
                        onManage={onManage ? (event) => open(item, event) : undefined}
                        origins={
                          item.origins?.length ? (
                            <WorkspaceAttachmentOrigins item={item} workspace={workspace} compact />
                          ) : undefined
                        }
                        actions={
                          item.type === 'issue'
                            ? taskMenu && (
                                <WorktreeCardTaskActions
                                  item={item}
                                  url={url}
                                  isCardTask={Boolean(liveTask)}
                                  actions={taskMenu.actions}
                                  onOpenChange={taskMenu.onOpenChange}
                                />
                              )
                            : renderReviewActions?.(row)
                        }
                      />
                      {live && 'baseRefName' in live && live.baseRefName ? (
                        <div className="ps-5.5 text-2xs text-muted-foreground">
                          {t('workspace.links.reviewTarget', 'Target: {{branch}}', {
                            branch: live.baseRefName
                          })}
                        </div>
                      ) : null}
                    </WorktreeCardReferenceItem>
                  )
                })}
              </WorktreeCardDetailSectionContent>
            </WorktreeCardDetailSection>
          ))
        : null}
      {!rows.length && onManage ? (
        <WorktreeCardDetailSection>
          <DetailHeader
            icon={<Link2 className="size-3" />}
            label={t('workspace.links.title', 'Linked work')}
            onAddReference={onManage}
          />
        </WorktreeCardDetailSection>
      ) : null}
    </div>
  )
}

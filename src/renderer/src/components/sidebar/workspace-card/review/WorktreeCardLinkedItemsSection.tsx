import React from 'react'
import { keyedHostedReviewerVotes } from '../../../../../../shared/source-control/hosted-review/hosted-reviewer-vote-keys'
import { GitPullRequest, Link2, ListTodo } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { WorkspaceAttachment, Worktree } from '../../../../../../shared/worktree/types'
import {
  workspaceAttachmentLabel,
  workspaceAttachmentProviderLabel
} from '../metadata/worktree-attachment-editing'
import { getWorkspaceAttachmentSourceLabel } from './workspace-attachment-source-label'
import { WorktreeCardDetailSection } from '../details/WorktreeCardDetailSection'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import {
  getIssueTaskState,
  getLinearTaskState,
  type WorktreeTaskState
} from './worktree-task-state'
import { WorkspaceAttachmentOrigins } from './WorkspaceAttachmentOrigins'
import { WorktreeCardReferenceRow } from './WorktreeCardReferenceRow'
import { WorktreeCardTaskActions } from './WorktreeCardTaskDetailSection'
import type { WorktreeCardTaskActionHandlers } from './worktree-card-task-actions'
import type {
  WorkspaceReferenceDetails,
  WorkspaceReferenceDetailsMap
} from './workspace-reference-details'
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
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'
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
  showItems,
  filter,
  onManage,
  onOpen,
  renderReviewActions,
  taskMenu
}: {
  workspace?: Worktree
  referenceDetails?: WorkspaceReferenceDetailsMap
  review: WorktreeCardPrDisplay | null
  issue?: WorktreeCardIssueDisplay | null
  linearIssue?: WorktreeCardLinearIssueDisplay | null
  jiraIssue?: WorktreeCardJiraIssueDisplay | null
  showItems: boolean
  filter?: 'reviews' | 'tasks'
  onManage?: (event: React.MouseEvent) => void
  onOpen?: (url: string, event: React.MouseEvent) => void
  taskMenu?: { actions: WorktreeCardTaskActionHandlers; onOpenChange: (open: boolean) => void }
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
    <WorktreeCardDetailSection data-workspace-hover-linked-items="">
      {showItems
        ? groups.map((group) => (
            <div key={group.label} className="space-y-1.5">
              <DetailHeader
                icon={group.icon}
                label={`${group.label} · ${group.rows.length}`}
                onAddReference={onManage}
              />
              <div className="divide-y divide-border">
                {group.rows.map((row) => {
                  const { item, key, url, detail, live, liveTask } = row
                  const label = workspaceAttachmentLabel(item)
                  const source = getWorkspaceAttachmentSourceLabel(item)
                  return (
                    <div
                      key={key}
                      className="space-y-1 py-1.5"
                      data-workspace-hover-reference={key}
                    >
                      <WorktreeCardReferenceRow
                        review={live}
                        kind={item.type}
                        title={detail?.title || item.title || (live?.url ? live.title : label)}
                        label={label}
                        provider={workspaceAttachmentProviderLabel(item)}
                        source={source}
                        stale={detail?.stale}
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
                        <div className="pl-5 text-2xs text-muted-foreground">
                          {t('workspace.links.reviewTarget', 'Target: {{branch}}', {
                            branch: live.baseRefName
                          })}
                        </div>
                      ) : null}
                      {item.provider === 'bitbucket' && item.type === 'pr' ? (
                        <div className="space-y-1 pl-5 text-2xs text-muted-foreground">
                          {live && 'reviewerVotes' in live && live.reviewerVotes ? (
                            live.reviewerVotes.length ? (
                              keyedHostedReviewerVotes(live.reviewerVotes).map(({ vote, key }) => (
                                <div key={key} className="break-words">
                                  {vote.name}:{' '}
                                  {vote.decision === 'approved'
                                    ? t('workspace.links.voteApproved', 'Approved')
                                    : vote.decision === 'changes_requested'
                                      ? t(
                                          'workspace.links.voteChangesRequested',
                                          'Changes requested'
                                        )
                                      : vote.decision === 'pending'
                                        ? t('workspace.links.votePending', 'Awaiting review')
                                        : t('workspace.links.voteUnknown', 'Decision unavailable')}
                                </div>
                              ))
                            ) : (
                              <div>
                                {t('workspace.links.noReviewerVotes', 'No reviewer decisions')}
                              </div>
                            )
                          ) : (
                            <div>
                              {t(
                                'workspace.links.reviewerVotesUnavailable',
                                'Review information unavailable'
                              )}
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          ))
        : null}
      {!rows.length && onManage ? (
        <DetailHeader
          icon={<Link2 className="size-3" />}
          label={t('workspace.links.title', 'Linked work')}
          onAddReference={onManage}
        />
      ) : null}
    </WorktreeCardDetailSection>
  )
}

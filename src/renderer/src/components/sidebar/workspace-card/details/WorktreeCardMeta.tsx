import React from 'react'
import { isTaskIntegrationVisible } from '#shared/work-items/task-providers'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { hasComment, hasWorktreeCardDetails } from '../metadata/WorktreeCardMetaBadges'
import { useWorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import { preloadCommentMarkdown } from '../../../comment-markdown/comment-markdown-lazy'
import { useActivityThreadHoverCardIntent } from '@/components/activity/thread-preview/activity-thread-hover-card-intent'
import type * as WorktreeCardHoverContentModule from './WorktreeCardHoverContent'
import {
  getUnstoredLiveReviewRow,
  getWorkspaceHoverAttachments
} from '../review/workspace-hover-attachments'

const loadWorktreeCardHoverContent = (): Promise<typeof WorktreeCardHoverContentModule> =>
  import('./WorktreeCardHoverContent')

const LazyWorktreeCardHoverContent = lazyWithRetry(
  () =>
    loadWorktreeCardHoverContent().then((module) => ({
      default: module.WorktreeCardHoverContent
    })),
  { reloadKey: 'worktree-card-hover-content' }
)

export function WorktreeCardDetailsHover({
  workspace,
  integrationVisibility,
  referenceDetails,
  onManageLinks,
  issue,
  linearIssue,
  jiraIssue,
  review,
  comment,
  automationProvenance,
  cliProvenance,
  bot,
  children,
  branchName,
  workspaceTitle,
  identityNotes,
  renameFrom,
  identityOrder = 'workspace-first',
  workspaceTitleRenameDisabled = false,
  autoNameFailure,
  detailsAfter,
  openDelay = 250,
  closeDelay = 120,
  onRenameWorkspaceTitle,
  onWorkspaceTitleEditingChange,
  onEditIssue,
  onEditComment,
  onOpenGitHubIssueInOrca,
  onOpenIssueInBrowser,
  onOpenLinearIssueInOrca,
  onOpenReviewInOrca,
  onUnlinkReview,
  onOpenAutomation,
  onOpenAutomationRun,
  hoverControl,
  linkedItems = true
}: WorktreeCardDetailsHoverProps): React.JSX.Element {
  const internalHoverControl = useWorktreeCardDetailsHoverControl()
  const detailsHoverControl = hoverControl ?? internalHoverControl
  const { hoverOpen, contextMenuOpen, handleHoverOpenChange, trackPointer } = detailsHoverControl
  const [workspaceTitleEditing, setWorkspaceTitleEditing] = React.useState(false)
  const pendingWorkspaceTitleCloseRef = React.useRef(false)
  const handleWorkspaceTitleEditingChange = React.useCallback(
    (editing: boolean): void => {
      setWorkspaceTitleEditing(editing)
      onWorkspaceTitleEditingChange?.(editing)
      if (!editing && pendingWorkspaceTitleCloseRef.current) {
        pendingWorkspaceTitleCloseRef.current = false
        handleHoverOpenChange(false)
      }
    },
    [handleHoverOpenChange, onWorkspaceTitleEditingChange]
  )
  const handleEffectiveHoverOpenChange = React.useCallback(
    (next: boolean): void => {
      if (!next && workspaceTitleEditing) {
        pendingWorkspaceTitleCloseRef.current = true
        return
      }
      pendingWorkspaceTitleCloseRef.current = false
      handleHoverOpenChange(next)
    },
    [handleHoverOpenChange, workspaceTitleEditing]
  )
  // Same rest-to-peek intent as agent activity rows so passing pointers don't flash the card.
  const hoverIntent = useActivityThreadHoverCardIntent({
    open: hoverOpen || workspaceTitleEditing,
    onOpenChange: handleEffectiveHoverOpenChange,
    openDelay
  })
  const showIdentityHeader = Boolean(branchName || workspaceTitle || identityNotes?.length)
  const attachments = getWorkspaceAttachments(workspace ?? {}).filter((item) =>
    isTaskIntegrationVisible(integrationVisibility, item.provider)
  )
  const linkedItemsFilter =
    linkedItems === 'reviews' || linkedItems === 'tasks' ? linkedItems : undefined
  const showAttachmentCollection = Boolean(
    linkedItems &&
    (linkedItemsFilter
      ? attachments.some((item) =>
          linkedItemsFilter === 'reviews' ? item.type !== 'issue' : item.type === 'issue'
        )
      : attachments.length > 1 ||
        (attachments.length === 1 &&
          (attachments[0].type === 'issue'
            ? workspace !== undefined &&
              !getWorkspaceHoverAttachments(
                workspace,
                { issue, linearIssue, jiraIssue, review },
                referenceDetails,
                attachments
              ).liveMatched[0]
            : !review || getUnstoredLiveReviewRow(attachments, review, referenceDetails) !== null)))
  )
  const effectiveOpen = workspaceTitleEditing || (!contextMenuOpen && hoverOpen)
  const hasOpenedHover = useLatchedOpen(effectiveOpen)

  if (
    !showIdentityHeader &&
    attachments.length === 0 &&
    !onManageLinks &&
    !hasWorktreeCardDetails({
      issue,
      linearIssue,
      jiraIssue,
      review,
      comment,
      automationProvenance,
      cliProvenance,
      bot
    }) &&
    !autoNameFailure &&
    !detailsAfter
  ) {
    return children
  }

  return (
    <HoverCard
      open={effectiveOpen}
      onOpenChange={hoverIntent.onOpenChange}
      openDelay={0}
      closeDelay={closeDelay}
    >
      <HoverCardTrigger
        asChild
        {...hoverIntent.triggerHandlers}
        onPointerEnter={(event) => {
          hoverIntent.triggerHandlers.onPointerEnter(event)
          if (event.pointerType !== 'touch' && event.buttons === 0) {
            trackPointer(true)
          }
          void loadWorktreeCardHoverContent().catch(() => {})
          if (hasComment(comment)) {
            preloadCommentMarkdown()
          }
        }}
        onPointerLeave={() => {
          hoverIntent.triggerHandlers.onPointerLeave()
          trackPointer(false)
        }}
      >
        {children}
      </HoverCardTrigger>
      {hasOpenedHover ? (
        <React.Suspense fallback={null}>
          <LazyWorktreeCardHoverContent
            workspace={workspace}
            integrationVisibility={integrationVisibility}
            referenceDetails={referenceDetails}
            onManageLinks={onManageLinks}
            issue={issue}
            linearIssue={linearIssue}
            jiraIssue={jiraIssue}
            review={review}
            comment={comment}
            automationProvenance={automationProvenance}
            cliProvenance={cliProvenance}
            bot={bot}
            branchName={branchName}
            workspaceTitle={workspaceTitle}
            identityNotes={identityNotes}
            renameFrom={renameFrom}
            identityOrder={identityOrder}
            workspaceTitleRenameDisabled={workspaceTitleRenameDisabled}
            autoNameFailure={autoNameFailure}
            detailsAfter={detailsAfter}
            onRenameWorkspaceTitle={onRenameWorkspaceTitle}
            onWorkspaceTitleEditingChange={handleWorkspaceTitleEditingChange}
            onEditIssue={onEditIssue}
            onEditComment={onEditComment}
            onOpenGitHubIssueInOrca={onOpenGitHubIssueInOrca}
            onOpenIssueInBrowser={onOpenIssueInBrowser}
            onOpenLinearIssueInOrca={onOpenLinearIssueInOrca}
            onOpenReviewInOrca={onOpenReviewInOrca}
            onUnlinkReview={onUnlinkReview}
            onOpenAutomation={onOpenAutomation}
            onOpenAutomationRun={onOpenAutomationRun}
            detailsHoverControl={detailsHoverControl}
            showIdentityHeader={showIdentityHeader}
            showAttachmentCollection={showAttachmentCollection}
            linkedItemsFilter={linkedItemsFilter}
          />
        </React.Suspense>
      ) : null}
    </HoverCard>
  )
}

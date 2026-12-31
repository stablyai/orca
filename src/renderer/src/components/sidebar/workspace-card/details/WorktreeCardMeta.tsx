import React from 'react'
import { getWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { hasComment, hasWorktreeCardDetails } from '../metadata/WorktreeCardMetaBadges'
import { useWorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import { preloadCommentMarkdown } from '../../../comment-markdown/comment-markdown-lazy'
import {
  HOVER_CARD_CLOSE_GRACE_MS,
  useActivityThreadHoverCardIntent
} from '@/components/activity/thread-preview/activity-thread-hover-card-intent'
import type * as WorktreeCardHoverContentModule from './WorktreeCardHoverContent'
import { showsAttachmentCollection } from '../review/workspace-hover-attachments'
import { useTitleEditingHold } from './use-title-editing-hold'

export const loadWorktreeCardHoverContent = (): Promise<typeof WorktreeCardHoverContentModule> =>
  import('./WorktreeCardHoverContent')

export const LazyWorktreeCardHoverContent = lazyWithRetry(
  () =>
    loadWorktreeCardHoverContent().then((module) => ({
      default: module.WorktreeCardHoverContent
    })),
  { reloadKey: 'worktree-card-hover-content' }
)

export function WorktreeCardDetailsHover({
  workspace,
  repo,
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
  activeWorker,
  children,
  branchName,
  workspaceTitle,
  titleTab,
  identityNotes,
  renameFrom,
  identityOrder = 'workspace-first',
  workspaceTitleRenameDisabled = false,
  autoNameFailure,
  detailsAfter,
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
  const {
    editing: workspaceTitleEditing,
    onEditingChange: handleWorkspaceTitleEditingChange,
    onOpenChange: handleEffectiveHoverOpenChange
  } = useTitleEditingHold(handleHoverOpenChange, onWorkspaceTitleEditingChange)
  const hoverIntent = useActivityThreadHoverCardIntent({
    open: hoverOpen || workspaceTitleEditing,
    heldOpen: detailsHoverControl.detailMenuOpen || workspaceTitleEditing,
    onOpenChange: handleEffectiveHoverOpenChange
  })
  const showIdentityHeader = Boolean(branchName || workspaceTitle || identityNotes?.length)
  const attachments = getWorkspaceAttachments(workspace ?? {})
  const linkedItemsFilter =
    linkedItems === 'reviews' || linkedItems === 'tasks' ? linkedItems : undefined
  const showAttachmentCollection = showsAttachmentCollection(
    { workspace, referenceDetails, issue, linearIssue, jiraIssue, review, comment },
    linkedItems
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
      bot,
      activeWorker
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
      closeDelay={HOVER_CARD_CLOSE_GRACE_MS}
      contentRef={hoverIntent.contentRef}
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
        onPointerLeave={(event) => {
          hoverIntent.triggerHandlers.onPointerLeave(event)
          trackPointer(false)
        }}
      >
        {children}
      </HoverCardTrigger>
      {hasOpenedHover ? (
        <React.Suspense fallback={null}>
          <LazyWorktreeCardHoverContent
            workspace={workspace}
            repo={repo}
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
            activeWorker={activeWorker}
            branchName={branchName}
            workspaceTitle={workspaceTitle}
            titleTab={titleTab}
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

import React from 'react'
import { Info, Pencil, StickyNote } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { HoverCardContent } from '@/components/ui/hover-card'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { SelectedTextCopyMenu } from '@/components/clipboard/SelectedTextCopyMenu'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WORKTREE_NATIVE_CONTEXT_MENU_ATTR } from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import { useWorkspaceReferenceLinkActions } from '../review/use-workspace-reference-link-actions'
import { WorktreeCardLinkedItemsSection } from '../review/WorktreeCardLinkedItemsSection'
import { WorktreeCardLinkedReviewActions } from '../review/WorktreeCardReviewActions'
import { WorktreeCardReviewDetailSection } from '../review/WorktreeCardReviewDetailSection'
import { getReviewLabels } from '../review/WorktreeCardReviewLabels'
import { WorktreeCardTaskDetailSection } from '../review/WorktreeCardTaskDetailSection'
import { useWslHostOffForRepo } from '../review/use-wsl-host-off-review'
import { getWorktreeCardTaskActions } from '../review/worktree-card-task-actions'
import { DetailHeader, MetadataActionIcon } from '../metadata/WorktreeCardMetadataControls'
import { hasComment } from '../metadata/WorktreeCardMetaBadges'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'
import { WorktreeCardAutomationDetailSection } from './WorktreeCardAutomationDetailSection'
import { WorktreeCardOriginDetailSections } from './WorktreeCardBotDetailSection'
import { WorktreeCardHoverIdentityHeader } from './WorktreeCardHoverIdentityHeader'
import type { WorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'
import { CommentMarkdownAsync } from '../../../comment-markdown/comment-markdown-lazy'
import { WslMoveStayedWorkspaceText } from '../../../wsl-move/after-move/WslMoveStayedWorkspaceNotice'
import { useStayedWorkspace } from '../../../wsl-move/after-move/wsl-move-stayed-workspace-store'

const LazyWorktreeCardAutoNameFailureSection = lazyWithRetry(
  () =>
    import('./WorktreeCardAutoNameFailureSection').then((module) => ({
      default: module.WorktreeCardAutoNameFailureSection
    })),
  { reloadKey: 'worktree-card-auto-name-failure-section' }
)

const COMMENT_MARKDOWN_CLASS_NAME =
  'text-[11.5px] text-foreground break-words leading-normal [&_.comment-md-p]:block [&_.comment-md-p+.comment-md-p]:mt-1'

export type WorktreeCardHoverContentProps = Omit<
  WorktreeCardDetailsHoverProps,
  'children' | 'onWorkspaceTitleEditingChange' | 'hoverControl'
> & {
  detailsHoverControl: WorktreeCardDetailsHoverControl
  showIdentityHeader: boolean
  showAttachmentCollection: boolean
  linkedItemsFilter?: 'reviews' | 'tasks'
  onWorkspaceTitleEditingChange: (editing: boolean) => void
}

export function WorktreeCardHoverContent({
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
  detailsHoverControl,
  showIdentityHeader,
  showAttachmentCollection,
  linkedItemsFilter
}: WorktreeCardHoverContentProps): React.JSX.Element {
  const t = useTranslate()
  const hostOff = useWslHostOffForRepo(repo)
  const reviewRepo = hostOff ? undefined : repo
  const stayed = useStayedWorkspace(workspace?.id, { withClosed: true })
  const { reviewMenuOpen, handleIssueMenuOpenChange, handleReviewMenuOpenChange, closeHover } =
    detailsHoverControl
  const { linkActionPopoverProps, onOpenLink, onAuxClickCapture } =
    useWorkspaceReferenceLinkActions(workspace?.id, detailsHoverControl)

  const dismissAndRun = React.useCallback(
    (handler: ((event: React.MouseEvent) => void) | undefined) => (event: React.MouseEvent) => {
      closeHover()
      handler?.(event)
    },
    [closeHover]
  )

  const taskActions = getWorktreeCardTaskActions(closeHover, {
    onEditIssue,
    onOpenGitHubIssueInOrca,
    onOpenIssueInBrowser,
    onOpenLinearIssueInOrca
  })

  const hasPrecedingReviewContent = Boolean(showIdentityHeader || autoNameFailure || stayed)
  const hasReview = Boolean(review)
  const hasTasks = Boolean(issue || linearIssue || jiraIssue)

  return (
    <>
      <span className="contents" onClick={(event) => event.stopPropagation()}>
        <LinkActionPopover {...linkActionPopoverProps} />
      </span>
      <HoverCardContent
        side="right"
        align="start"
        sideOffset={8}
        variant="workspace-details"
        motion="row"
        className="[&:not(:has(>:not(:only-child),>:only-child>:not([data-slot=collapsible]),>:only-child>[data-slot=collapsible]>:not([hidden])))]:hidden"
        {...{ [WORKTREE_NATIVE_CONTEXT_MENU_ATTR]: '' }}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onAuxClickCapture={onAuxClickCapture}
        onWheel={(event) => event.stopPropagation()}
      >
        <SelectedTextCopyMenu className="space-y-2">
          {showIdentityHeader && (
            <WorktreeCardHoverIdentityHeader
              branchName={branchName}
              workspaceTitle={workspaceTitle}
              tab={titleTab}
              identityNotes={identityNotes}
              renameFrom={renameFrom}
              identityOrder={identityOrder}
              workspaceTitleRenameDisabled={workspaceTitleRenameDisabled}
              onRenameWorkspaceTitle={onRenameWorkspaceTitle}
              onWorkspaceTitleEditingChange={onWorkspaceTitleEditingChange}
            />
          )}

          {autoNameFailure ? (
            <React.Suspense fallback={null}>
              <LazyWorktreeCardAutoNameFailureSection failure={autoNameFailure} />
            </React.Suspense>
          ) : null}

          {stayed ? (
            <div className="flex gap-2 text-xs leading-4">
              <Info className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <WslMoveStayedWorkspaceText workspace={stayed} />
              </div>
            </div>
          ) : null}

          {!showAttachmentCollection ? (
            <>
              <Collapse
                open={hasReview}
                className={cn(
                  'flow-root',
                  hasPrecedingReviewContent ? '-mt-2' : !hasReview && 'mb-0'
                )}
              >
                <div className={hasPrecedingReviewContent ? 'pt-2' : undefined}>
                  <WorktreeCardReviewDetailSection
                    reviewLabels={getReviewLabels(reviewRepo, review)}
                    review={review}
                    stale={hostOff}
                    onManageLinks={onManageLinks ? dismissAndRun(onManageLinks) : undefined}
                    reviewMenuOpen={reviewMenuOpen}
                    onReviewMenuOpenChange={handleReviewMenuOpenChange}
                    onOpenReviewInOrca={onOpenReviewInOrca}
                    onOpenLink={onOpenLink}
                    onUnlinkReview={onUnlinkReview}
                    closeHover={closeHover}
                  />
                </div>
              </Collapse>

              <Collapse
                open={hasTasks}
                className={cn(
                  'flow-root',
                  hasPrecedingReviewContent || hasReview ? '-mt-2' : !hasTasks && 'mb-0'
                )}
              >
                <div className={hasPrecedingReviewContent || hasReview ? 'pt-2' : undefined}>
                  <WorktreeCardTaskDetailSection
                    issue={issue}
                    linearIssue={linearIssue}
                    jiraIssue={jiraIssue}
                    stale={hostOff}
                    actions={taskActions}
                    onMenuOpenChange={handleIssueMenuOpenChange}
                    onOpenLink={onOpenLink}
                    onManageLinks={onManageLinks ? dismissAndRun(onManageLinks) : undefined}
                  />
                </div>
              </Collapse>
            </>
          ) : null}
          <WorktreeCardLinkedItemsSection
            renderReviewLabels={(item) => getReviewLabels(reviewRepo, review, item)}
            workspace={workspace}
            referenceDetails={referenceDetails}
            review={review}
            issue={issue}
            linearIssue={linearIssue}
            jiraIssue={jiraIssue}
            stale={hostOff}
            showItems={showAttachmentCollection}
            filter={linkedItemsFilter}
            onManage={onManageLinks ? dismissAndRun(onManageLinks) : undefined}
            onOpen={onOpenLink}
            taskMenu={{ actions: taskActions, onOpenChange: handleIssueMenuOpenChange }}
            renderReviewActions={({ item, storedItem, live }) => (
              <WorktreeCardLinkedReviewActions
                item={item}
                review={live}
                onOpenChange={handleReviewMenuOpenChange}
                onOpenInOrca={onOpenReviewInOrca}
                // An unstored live row can only be hidden by GitHub's suppression; others have no link to drop.
                onUnlink={
                  onUnlinkReview && (storedItem || live?.provider === 'github')
                    ? () => onUnlinkReview(storedItem)
                    : undefined
                }
                closeHover={closeHover}
              />
            )}
          />

          {automationProvenance && (
            <WorktreeCardAutomationDetailSection
              provenance={automationProvenance}
              onOpenAutomation={onOpenAutomation ? dismissAndRun(onOpenAutomation) : undefined}
              onOpenAutomationRun={
                onOpenAutomationRun ? dismissAndRun(onOpenAutomationRun) : undefined
              }
            />
          )}

          <WorktreeCardOriginDetailSections bot={bot} cliProvenance={cliProvenance} />

          {hasComment(comment) && (
            <WorktreeCardDetailSection>
              <DetailHeader
                icon={<StickyNote className="size-3 text-muted-foreground" />}
                label={t('auto.components.sidebar.WorktreeCardMeta.93cbea12c2', 'Notes')}
                actions={
                  onEditComment ? (
                    <MetadataActionIcon
                      label={t('auto.components.sidebar.WorktreeCardMeta.c7fa72ead0', 'Edit notes')}
                      onClick={onEditComment}
                    >
                      <Pencil className="size-3" />
                    </MetadataActionIcon>
                  ) : null
                }
              />
              <WorktreeCardDetailSectionContent className="space-y-2">
                <CommentMarkdownAsync
                  content={comment ?? ''}
                  className={COMMENT_MARKDOWN_CLASS_NAME}
                  // Mirrors remark-breaks so the fallback keeps the note's line count.
                  fallbackClassName="whitespace-pre-wrap"
                />
              </WorktreeCardDetailSectionContent>
            </WorktreeCardDetailSection>
          )}

          {detailsAfter}
        </SelectedTextCopyMenu>
      </HoverCardContent>
    </>
  )
}

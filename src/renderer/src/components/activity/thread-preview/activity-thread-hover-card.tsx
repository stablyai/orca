import React, { useCallback, useEffect } from 'react'
import { Pencil, StickyNote } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { HoverCardContent } from '@/components/ui/hover-card'
import { SelectedTextCopyMenu } from '@/components/clipboard/SelectedTextCopyMenu'
import { useOpenThroughExit } from '@/hooks/use-open-through-exit'
import { useTranslate } from '@/i18n/use-translate'
import CommentMarkdown from '../../comment-markdown/CommentMarkdown'
import {
  DetailHeader,
  MetadataActionIcon
} from '../../sidebar/workspace-card/metadata/WorktreeCardMetadataControls'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from '../../sidebar/workspace-card/details/WorktreeCardDetailSection'
import { useWslHostOffForRepo } from '../../sidebar/workspace-card/review/use-wsl-host-off-review'
import { WorktreeCardTaskDetailSection } from '../../sidebar/workspace-card/review/WorktreeCardTaskDetailSection'
import { getWorktreeCardTaskActions } from '../../sidebar/workspace-card/review/worktree-card-task-actions'
import { WorktreeCardReviewDetailSection } from '../../sidebar/workspace-card/review/WorktreeCardReviewDetailSection'
import { WorktreeCardAutomationDetailSection } from '../../sidebar/workspace-card/details/WorktreeCardAutomationDetailSection'
import { WorkspaceUrlRow } from '../../workspace-url-row'
import { WorktreeCardPortsDetails } from '../../sidebar/workspace-card/details/WorktreeCardPorts'
import { WORKTREE_NATIVE_CONTEXT_MENU_ATTR } from '../../sidebar/workspace-actions/context-menu/worktree-context-menu-policy'
import { useWorktreeCardDetailsHoverControl } from '../../sidebar/workspace-card/details/worktree-card-details-hover-state'
import { useWorktreeCardFoundation } from '../../sidebar/workspace-card/controller/use-worktree-card-foundation'
import { useWorktreeCardReviewDetails } from '../../sidebar/workspace-card/details/use-worktree-card-review-details'
import { useWorktreeCardLinkedDetails } from '../../sidebar/workspace-card/details/use-worktree-card-linked-details'
import { useWorktreeCardLifecycleEffects } from '../../sidebar/workspace-card/controller/use-worktree-card-lifecycle-effects'
import { useWorktreeCardSecondaryDetails } from '../../sidebar/workspace-card/details/use-worktree-card-secondary-details'
import { useWorkspaceReferenceLinkActions } from '../../sidebar/workspace-card/review/use-workspace-reference-link-actions'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import {
  ActivityThreadHoverCardSummary,
  type ActivityThreadHoverCardFacts
} from './activity-thread-hover-card-summary'
import { ActivityThreadHoverCardRoot } from './activity-thread-hover-card-root'
import type { AgentPaneThread } from '../threads/activity-thread-types'

type ActivityThreadHoverCardProps = {
  thread: AgentPaneThread
  facts?: ActivityThreadHoverCardFacts
  children: React.ReactElement
  onJumpToWorkspace?: (thread: AgentPaneThread) => void
  canJumpToWorkspace?: boolean
  /** Keeps the preview closed, e.g. while the row's right-click menu covers it. */
  suppressed?: boolean
}

export function ActivityThreadHoverCard({
  thread,
  facts,
  children,
  onJumpToWorkspace,
  canJumpToWorkspace,
  suppressed = false
}: ActivityThreadHoverCardProps): React.JSX.Element {
  const detailsHoverControl = useWorktreeCardDetailsHoverControl()
  const open = detailsHoverControl.hoverOpen && !suppressed
  const contentMounted = useOpenThroughExit(open)
  const { closeHover } = detailsHoverControl
  useEffect(() => {
    if (suppressed) {
      closeHover()
    }
  }, [suppressed, closeHover])
  const { linkActionPopoverProps, onOpenLink, onAuxClickCapture } =
    useWorkspaceReferenceLinkActions(thread.worktree.id, detailsHoverControl)

  return (
    <ActivityThreadHoverCardRoot
      open={open}
      heldOpen={detailsHoverControl.detailMenuOpen}
      onOpenChange={detailsHoverControl.handleHoverOpenChange}
      enabled={!suppressed}
      onPointerInside={detailsHoverControl.trackPointer}
      trigger={children}
    >
      <span className="contents" onClick={(event) => event.stopPropagation()}>
        <LinkActionPopover {...linkActionPopoverProps} />
      </span>
      {detailsHoverControl.detailsWanted && !suppressed ? (
        <WorkspaceDetailsReader worktree={thread.worktree} repo={thread.repo} />
      ) : null}
      {contentMounted ? (
        <ActivityThreadHoverCardContent
          thread={thread}
          facts={facts}
          onOpenLink={onOpenLink}
          onAuxClickCapture={onAuxClickCapture}
          detailsHoverControl={detailsHoverControl}
          onJumpToWorkspace={onJumpToWorkspace}
          canJumpToWorkspace={canJumpToWorkspace}
        />
      ) : null}
    </ActivityThreadHoverCardRoot>
  )
}

/** Loads the card's review and tasks. Mounted from just before the card opens until it closes, so
 *  opening joins the reads already under way. */
function WorkspaceDetailsReader({
  worktree,
  repo
}: Pick<AgentPaneThread, 'worktree' | 'repo'>): null {
  const foundation = useWorktreeCardFoundation({ worktree, repo: repo ?? undefined })
  const review = useWorktreeCardReviewDetails({
    worktree,
    repo: repo ?? undefined,
    hasProjectGroups: foundation.hasProjectGroups,
    cardProps: foundation.cardProps,
    newCardStyle: foundation.newCardStyle
  })

  useWorktreeCardLifecycleEffects({
    worktree,
    repo: repo ?? undefined,
    isFolder: review.isFolder,
    hostedReviewCacheKey: review.hostedReviewCacheKey,
    cachedBranchFallbackGitHubPRNumber: review.cachedBranchFallbackGitHubPRNumber,
    linkedGitLabMR: review.linkedGitLabMR,
    linkedBitbucketPR: review.linkedBitbucketPR,
    linkedAzureDevOpsPR: review.linkedAzureDevOpsPR,
    linkedGiteaPR: review.linkedGiteaPR,
    branch: review.branch,
    fetchHostedReviewForBranch: foundation.fetchHostedReviewForBranch,
    shouldRefreshHostedReview: false,
    newCardStyle: true,
    hoverDetailsOpen: true,
    showIssue: true,
    issueCacheKey: review.issueCacheKey,
    fetchIssue: foundation.fetchIssue,
    showLinearIssue: true,
    fetchLinearIssue: foundation.fetchLinearIssue,
    linearSourceContext: review.linearSourceContext,
    linearWorkspaceId: review.linearWorkspaceId
  })
  return null
}

function ActivityThreadHoverCardContent({
  thread,
  facts,
  onOpenLink,
  onAuxClickCapture,
  detailsHoverControl,
  onJumpToWorkspace,
  canJumpToWorkspace
}: {
  thread: AgentPaneThread
  facts?: ActivityThreadHoverCardFacts
  onOpenLink: (url: string, event: React.MouseEvent) => void
  onAuxClickCapture: (event: React.MouseEvent) => void
  detailsHoverControl: ReturnType<typeof useWorktreeCardDetailsHoverControl>
  onJumpToWorkspace?: (thread: AgentPaneThread) => void
  canJumpToWorkspace?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { worktree, repo } = thread
  const hostOff = useWslHostOffForRepo(repo ?? undefined)
  const foundation = useWorktreeCardFoundation({ worktree, repo: repo ?? undefined })
  const review = useWorktreeCardReviewDetails({
    worktree,
    repo: repo ?? undefined,
    hasProjectGroups: foundation.hasProjectGroups,
    cardProps: foundation.cardProps,
    newCardStyle: foundation.newCardStyle
  })
  const linked = useWorktreeCardLinkedDetails({
    worktree,
    newCardStyle: foundation.newCardStyle,
    deleteState: foundation.deleteState,
    branch: review.branch,
    issueEntry: review.issueEntry,
    linearIssueEntry: review.linearIssueEntry,
    linearIssueFallbackEntry: review.linearIssueFallbackEntry,
    prDisplay: review.prDisplay
  })

  const secondary = useWorktreeCardSecondaryDetails({
    worktree,
    repo: repo ?? undefined,
    statusPrDisplay: null,
    showStatus: true,
    showIssue: true,
    showLinearIssue: true,
    showJiraIssue: true,
    showPR: true,
    showAutomation: true,
    showCli: false,
    showComment: true,
    showPorts: true,
    issueDisplay: linked.issueDisplay,
    linearIssue: linked.linearIssue,
    linearIssueDisplay: linked.linearIssueDisplay,
    jiraIssueDisplay: linked.jiraIssueDisplay,
    prDisplay: review.prDisplay,
    linkedGitLabMR: review.linkedGitLabMR,
    linkedBitbucketPR: review.linkedBitbucketPR,
    linkedAzureDevOpsPR: review.linkedAzureDevOpsPR,
    linkedGiteaPR: review.linkedGiteaPR,
    newCardStyle: foundation.newCardStyle,
    newCardStyleV2: foundation.newCardStyleV2,
    compactCards: foundation.compactCards,
    cardDetails: foundation.cardDetails,
    agentActivityDisplayMode: foundation.agentActivityDisplayMode,
    workspacePorts: foundation.workspacePorts,
    openTaskPage: foundation.openTaskPage,
    updateWorktreeMeta: foundation.updateWorktreeMeta,
    settings: foundation.settings
  })

  const taskActions = getWorktreeCardTaskActions(detailsHoverControl.closeHover, {
    onEditIssue: foundation.handleEditIssue,
    onOpenGitHubIssueInOrca: secondary.handleOpenGitHubIssueInOrca,
    onOpenIssueInBrowser: secondary.handleOpenIssueInBrowser,
    onOpenLinearIssueInOrca: secondary.handleOpenLinearIssueInOrca
  })

  const dismissAndRun = useCallback(
    (handler: ((event: React.MouseEvent) => void) | undefined) => (event: React.MouseEvent) => {
      detailsHoverControl.closeHover()
      handler?.(event)
    },
    [detailsHoverControl]
  )

  return (
    <HoverCardContent
      side="right"
      align="start"
      sideOffset={8}
      motion="row"
      className="w-80 max-h-[30rem] overflow-y-auto p-3 text-xs scrollbar-sleek"
      {...{ [WORKTREE_NATIVE_CONTEXT_MENU_ATTR]: '' }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onAuxClickCapture={onAuxClickCapture}
    >
      <SelectedTextCopyMenu className={facts ? 'space-y-3' : 'space-y-2'}>
        <ActivityThreadHoverCardSummary
          thread={thread}
          facts={facts}
          settings={foundation.settings}
          onJumpToWorkspace={
            onJumpToWorkspace ? dismissAndRun(() => onJumpToWorkspace(thread)) : undefined
          }
          canJumpToWorkspace={canJumpToWorkspace}
        />
        {/* Pull Request / Review */}
        <Collapse
          open={Boolean(secondary.hoverReview)}
          className={facts ? '-mt-3 flow-root' : '-mt-2 flow-root'}
        >
          <div className={facts ? 'pt-3' : 'pt-2'}>
            <WorktreeCardReviewDetailSection
              review={secondary.hoverReview}
              stale={hostOff}
              onManageLinks={dismissAndRun(foundation.handleManageLinks)}
              reviewMenuOpen={detailsHoverControl.reviewMenuOpen}
              onReviewMenuOpenChange={detailsHoverControl.handleReviewMenuOpenChange}
              onOpenReviewInOrca={secondary.handleOpenReviewInOrca}
              onOpenLink={onOpenLink}
              onUnlinkReview={secondary.canUnlinkReview ? secondary.handleUnlinkReview : undefined}
              closeHover={detailsHoverControl.closeHover}
            />
          </div>
        </Collapse>

        <Collapse
          open={Boolean(
            secondary.hoverIssue || secondary.hoverLinearIssue || secondary.hoverJiraIssue
          )}
          className={facts ? '-mt-3 flow-root' : '-mt-2 flow-root'}
        >
          <div className={facts ? 'pt-3' : 'pt-2'}>
            <WorktreeCardTaskDetailSection
              issue={secondary.hoverIssue}
              linearIssue={secondary.hoverLinearIssue}
              jiraIssue={secondary.hoverJiraIssue}
              stale={hostOff}
              actions={taskActions}
              onMenuOpenChange={detailsHoverControl.handleIssueMenuOpenChange}
              onOpenLink={onOpenLink}
              onManageLinks={dismissAndRun(foundation.handleManageLinks)}
            />
          </div>
        </Collapse>

        {/* Automation Provenance */}
        {secondary.metaAutomationProvenance && (
          <WorktreeCardAutomationDetailSection
            provenance={secondary.metaAutomationProvenance}
            onOpenAutomation={
              foundation.handleOpenAutomation
                ? dismissAndRun(foundation.handleOpenAutomation)
                : undefined
            }
            onOpenAutomationRun={
              foundation.handleOpenAutomationRun
                ? dismissAndRun(foundation.handleOpenAutomationRun)
                : undefined
            }
          />
        )}

        {/* Notes / Comment */}
        {(secondary.hoverComment ?? '').trim().length > 0 && (
          <WorktreeCardDetailSection>
            <DetailHeader
              icon={<StickyNote className="size-3 text-muted-foreground" />}
              label={t('auto.components.sidebar.WorktreeCardMeta.93cbea12c2', 'Notes')}
              actions={
                <MetadataActionIcon
                  label={t('auto.components.sidebar.WorktreeCardMeta.c7fa72ead0', 'Edit notes')}
                  onClick={foundation.handleEditComment}
                >
                  <Pencil className="size-3" />
                </MetadataActionIcon>
              }
            />
            <WorktreeCardDetailSectionContent className="space-y-2">
              <CommentMarkdown
                content={secondary.hoverComment ?? ''}
                className="text-[11.5px] text-foreground break-words leading-normal [&_.comment-md-p]:block [&_.comment-md-p+.comment-md-p]:mt-1"
              />
            </WorktreeCardDetailSectionContent>
          </WorktreeCardDetailSection>
        )}

        {/* Ports */}
        {worktree.workspaceUrl ? (
          <WorkspaceUrlRow worktreeId={worktree.id} url={worktree.workspaceUrl} />
        ) : null}
        {foundation.workspacePorts.length > 0 && (
          <WorktreeCardPortsDetails
            ports={foundation.workspacePorts}
            runtimeTarget={foundation.workspacePortTarget}
            collapsible
          />
        )}
      </SelectedTextCopyMenu>
    </HoverCardContent>
  )
}

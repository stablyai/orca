import React from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { getReadonlyWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachment } from '#shared/worktree/types'
import { WorktreeCardDetailsHover } from './WorktreeCardMeta'
import { WorktreeCardMetaBadges } from '../metadata/WorktreeCardMetaBadges'
import { WorktreeCardPortsDetails, WorktreeCardPortsTrigger } from './WorktreeCardPorts'
import { WorkspaceUrlRow, WorkspaceUrlTrigger } from '../../../workspace-url-row'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import type { WorktreeCardLinearIssueDisplay } from '../metadata/worktree-card-meta-types'
import { getWorkspaceAttachmentKey } from '#shared/workspace-attachments/workspace-attachment-normalization'
import { WorktreeCardLineActivity } from './worktree-card-line-activity'
import { lineIdentityNotes } from '../identity/worktree-card-title-display'
import { useWorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'
import { createIndicatorHoverHandlers } from '../identity/worktree-card-header-items'

const EMPTY_ATTACHMENTS: readonly WorkspaceAttachment[] = []

/** Ports and linked-item badges; the new card style keeps reviews beside the title.
 *  Why an element, not a component: hover triggers merge their props onto this exact div. */
export function renderWorktreeCardIndicators(
  card: WorktreeCardController,
  hasHoverDetails = false
): React.ReactElement | null {
  const {
    worktree,
    hasDetails,
    showPR,
    showIssue,
    newCardStyle,
    newCardStyleV2,
    reviewInStatusLane,
    hasPorts
  } = card
  if (!hasDetails && !hasPorts) {
    return null
  }
  const attachments = getReadonlyWorkspaceAttachments(worktree)
  let detailItemCount = 0
  let reviewCount = 0
  if (reviewInStatusLane) {
    for (let index = 0; index < attachments.length; index += 1) {
      if (attachments[index].type !== 'issue') {
        reviewCount += 1
      }
    }
  }
  const showReviewsInBadges = showPR && (!reviewInStatusLane || reviewCount > 1)
  let referenceItems: WorkspaceAttachment[] | null = null
  for (let index = 0; index < attachments.length; index += 1) {
    const item = attachments[index]
    if (newCardStyleV2 && item.type !== 'issue') {
      continue
    }
    detailItemCount += 1
    const showItem =
      item.type !== 'issue'
        ? showReviewsInBadges
        : item.provider === 'linear'
          ? card.showLinearIssue
          : item.provider === 'jira'
            ? card.showJiraIssue
            : showIssue
    if (showItem) {
      if (referenceItems === null) {
        referenceItems = []
      }
      referenceItems.push(item)
    }
  }
  return (
    <div className="flex shrink-0 items-center gap-1">
      {hasPorts && worktree.workspaceUrl ? (
        <WorkspaceUrlTrigger worktreeId={worktree.id} url={worktree.workspaceUrl} />
      ) : null}
      {hasPorts && <WorktreeCardPortsTrigger ports={card.workspacePorts} />}
      {hasDetails && (
        <WorktreeCardMetaBadges
          linkedItemCount={detailItemCount}
          referenceItems={referenceItems ?? EMPTY_ATTACHMENTS}
          referenceDetails={card.referenceDetails}
          issue={card.metaIssue}
          linearIssue={card.metaLinearIssue}
          jiraIssue={card.metaJiraIssue}
          review={newCardStyle ? null : card.metaReview}
          comment={card.metaComment}
          automationProvenance={card.metaAutomationProvenance}
          cliProvenance={card.metaCliProvenance}
          bot={card.metaBot}
          className="ml-0 pr-0"
          wrapLinear={
            newCardStyleV2
              ? (badge, item) => (
                  <WorktreeCardReferenceDetailsHover
                    card={card}
                    hasHoverDetails={hasHoverDetails}
                    linearIssue={item ? linearAttachmentDisplay(card, item) : card.metaLinearIssue}
                  >
                    {badge}
                  </WorktreeCardReferenceDetailsHover>
                )
              : undefined
          }
          wrapTaskStack={
            newCardStyleV2
              ? (badge) => (
                  <WorktreeCardReferenceDetailsHover
                    card={card}
                    hasHoverDetails={hasHoverDetails}
                    linkedItems="tasks"
                  >
                    {badge}
                  </WorktreeCardReferenceDetailsHover>
                )
              : undefined
          }
        />
      )}
    </div>
  )
}

function canUnlink(card: WorktreeCardController): boolean {
  if (card.affiliateListMode) {
    return false
  }
  if (card.canUnlinkReview) {
    return true
  }
  const attachments = getReadonlyWorkspaceAttachments(card.worktree)
  for (let i = 0; i < attachments.length; i += 1) {
    if (attachments[i].type !== 'issue') {
      return true
    }
  }
  return false
}

function linearAttachmentDisplay(
  card: WorktreeCardController,
  item: WorkspaceAttachment
): WorktreeCardLinearIssueDisplay {
  const identifier = item.identifier ?? item.linearIdentifier ?? ''
  if (card.metaLinearIssue?.identifier === identifier) {
    return card.metaLinearIssue
  }
  const detail = card.referenceDetails?.[getWorkspaceAttachmentKey(item)]
  return {
    identifier,
    title: detail?.title ?? identifier,
    url: detail?.url ?? item.url,
    stateName: detail?.stateName,
    stateType: detail?.stateType
  }
}

/** Minimal cards' hover over one PR or Linear icon, or a multi-reference stack. */
export function WorktreeCardReferenceDetailsHover({
  card,
  hasHoverDetails,
  review = null,
  reviewItem = null,
  linearIssue = null,
  linkedItems = false,
  children
}: {
  card: WorktreeCardController
  /** Whether a whole-card details hover also wraps this icon. */
  hasHoverDetails: boolean
  review?: WorktreeCardPrDisplay | null
  /** The linked item the review came from; unlink removes it, not the branch's PR. */
  reviewItem?: WorkspaceAttachment | null
  linearIssue?: WorktreeCardLinearIssueDisplay | null
  linkedItems?: boolean | 'reviews' | 'tasks'
  children: React.ReactElement<React.HTMLAttributes<HTMLElement>>
}): React.JSX.Element {
  const { worktree, repo, affiliateListMode, titleRenaming, reportReferenceHoverOpen } = card
  const control = useWorktreeCardDetailsHoverControl()
  const { detailsWanted, closeHover, handleHoverOpenChange } = control
  React.useEffect(() => {
    if (titleRenaming) {
      closeHover()
    }
  }, [titleRenaming, closeHover])
  // Why: the card only reads linked-item details while one of its hovers is open or about to be.
  React.useEffect(() => {
    if (!detailsWanted) {
      return
    }
    reportReferenceHoverOpen(true)
    return () => reportReferenceHoverOpen(false)
  }, [detailsWanted, reportReferenceHoverOpen])
  const onUnlinkReview = affiliateListMode
    ? undefined
    : linkedItems === 'reviews'
      ? card.handleUnlinkReview
      : reviewItem
        ? () => card.handleUnlinkReview(reviewItem)
        : review === card.hoverReview && canUnlink(card)
          ? () => card.handleUnlinkReview()
          : undefined
  // Why: marked as an identity indicator so a whole-card hover (rename error) yields to it.
  const indicator = createIndicatorHoverHandlers(
    card.detailsHoverControl.handleHoverOpenChange,
    hasHoverDetails
  )
  const indicatorProps: React.HTMLAttributes<HTMLElement> & {
    'data-worktree-card-identity-indicator': string
  } = {
    'data-worktree-card-identity-indicator': '',
    ...indicator,
    onPointerLeave: (event) => {
      indicator.onPointerLeave(event)
      // Why: handing back to the whole-card hover must not leave this one open beside it.
      const next = event.relatedTarget
      if (
        hasHoverDetails &&
        next instanceof Element &&
        event.currentTarget.closest('[data-worktree-card-hover-trigger]')?.contains(next)
      ) {
        handleHoverOpenChange(false)
      }
    }
  }
  const canOpenLinear =
    Boolean(card.linearIssue?.url) &&
    (linkedItems === 'tasks' || card.linearIssue?.identifier === linearIssue?.identifier)
  const canOpenGitHubIssue =
    linkedItems === 'tasks' &&
    Boolean(card.hoverIssue && 'url' in card.hoverIssue && card.hoverIssue.url)
  return (
    <WorktreeCardDetailsHover
      workspace={worktree}
      repo={repo}
      linkedItems={linkedItems}
      referenceDetails={card.referenceDetails}
      onManageLinks={affiliateListMode ? undefined : card.handleManageLinks}
      issue={linkedItems === 'tasks' ? card.hoverIssue : null}
      linearIssue={linkedItems === 'tasks' ? card.hoverLinearIssue : linearIssue}
      jiraIssue={linkedItems === 'tasks' ? card.hoverJiraIssue : null}
      review={linkedItems === 'reviews' ? card.hoverReview : review}
      comment={null}
      hoverControl={{
        ...control,
        handleHoverOpenChange: (open) => {
          if (!(open && titleRenaming)) {
            handleHoverOpenChange(open)
          }
        }
      }}
      onEditIssue={affiliateListMode ? undefined : card.handleEditIssue}
      onOpenGitHubIssueInOrca={canOpenGitHubIssue ? card.handleOpenGitHubIssueInOrca : undefined}
      onOpenIssueInBrowser={canOpenGitHubIssue ? card.handleOpenIssueInBrowser : undefined}
      onOpenLinearIssueInOrca={canOpenLinear ? card.handleOpenLinearIssueInOrca : undefined}
      onOpenReviewInOrca={
        repo
          ? (event, targetReview) => card.handleOpenReviewInOrca(event, targetReview ?? review)
          : undefined
      }
      onUnlinkReview={onUnlinkReview}
    >
      {React.cloneElement(children, indicatorProps)}
    </WorktreeCardDetailsHover>
  )
}

/** The classic card's hover over its meta-row badges. */
export function WorktreeCardMetaDetailsHover({
  card,
  children
}: {
  card: WorktreeCardController
  children: React.ReactElement
}): React.JSX.Element {
  const { worktree, repo, affiliateListMode, metaIssue, metaReview, workspacePorts } = card
  return (
    <WorktreeCardDetailsHover
      workspace={worktree}
      repo={repo}
      referenceDetails={card.referenceDetails}
      onManageLinks={affiliateListMode ? undefined : card.handleManageLinks}
      issue={metaIssue}
      linearIssue={card.metaLinearIssue}
      jiraIssue={card.metaJiraIssue}
      review={metaReview}
      comment={card.metaComment}
      automationProvenance={card.metaAutomationProvenance}
      cliProvenance={card.metaCliProvenance}
      bot={card.metaBot}
      autoNameFailure={card.autoNameFailure}
      detailsAfter={
        card.hasPorts ? (
          <>
            {worktree.workspaceUrl ? (
              <WorkspaceUrlRow worktreeId={worktree.id} url={worktree.workspaceUrl} />
            ) : null}
            <WorktreeCardPortsDetails
              ports={workspacePorts}
              runtimeTarget={card.workspacePortTarget}
            />
          </>
        ) : null
      }
      hoverControl={card.detailsHoverControl}
      onEditIssue={affiliateListMode ? undefined : card.handleEditIssue}
      onEditComment={affiliateListMode ? undefined : card.handleEditComment}
      onOpenGitHubIssueInOrca={
        metaIssue && 'url' in metaIssue && metaIssue.url
          ? card.handleOpenGitHubIssueInOrca
          : undefined
      }
      onOpenIssueInBrowser={
        metaIssue && 'url' in metaIssue && metaIssue.url ? card.handleOpenIssueInBrowser : undefined
      }
      onOpenLinearIssueInOrca={card.linearIssue?.url ? card.handleOpenLinearIssueInOrca : undefined}
      onOpenReviewInOrca={repo ? card.handleOpenReviewInOrca : undefined}
      onOpenReviewInBrowser={metaReview?.url ? card.handleOpenReviewInBrowser : undefined}
      onOpenAutomation={affiliateListMode ? undefined : card.handleOpenAutomation}
      onOpenAutomationRun={affiliateListMode ? undefined : card.handleOpenAutomationRun}
      onUnlinkReview={canUnlink(card) ? card.handleUnlinkReview : undefined}
    >
      {children}
    </WorktreeCardDetailsHover>
  )
}

/** Everything the workspace card says, wherever it opens from. */
export function identityHoverContent(
  card: WorktreeCardController,
  {
    branchName,
    workspaceTitle
  }: { branchName: string | undefined; workspaceTitle: string | undefined }
) {
  const { worktree, repo, affiliateListMode, hoverIssue, hoverReview, workspacePorts } = card
  return {
    workspace: worktree,
    repo,
    referenceDetails: card.referenceDetails,
    onManageLinks: affiliateListMode ? undefined : card.handleManageLinks,
    issue: hoverIssue,
    linearIssue: card.hoverLinearIssue,
    jiraIssue: card.hoverJiraIssue,
    review: hoverReview,
    comment: card.hoverComment,
    automationProvenance: card.metaAutomationProvenance,
    cliProvenance: card.metaCliProvenance,
    bot: card.metaBot,
    autoNameFailure: card.autoNameFailure,
    branchName,
    workspaceTitle,
    titleTab: card.tab?.tab,
    identityNotes: card.compactLine ? lineIdentityNotes(card) : undefined,
    renameFrom: card.lineTask ? worktree.displayName : undefined,
    workspaceTitleRenameDisabled: card.isDeleting || affiliateListMode,
    detailsAfter:
      card.compactLine || workspacePorts.length > 0 || worktree.workspaceUrl ? (
        <>
          {card.compactLine ? (
            <WorktreeCardLineActivity
              worktreeId={worktree.id}
              executionHostId={worktree.hostId ?? 'local'}
              runtimeOwnerEnvironmentId={worktree.runtimeOwnerEnvironmentId}
              workspaceMenuEnabled={!affiliateListMode}
            />
          ) : null}
          {worktree.workspaceUrl ? (
            <WorkspaceUrlRow worktreeId={worktree.id} url={worktree.workspaceUrl} />
          ) : null}
          {workspacePorts.length > 0 ? (
            <WorktreeCardPortsDetails
              ports={workspacePorts}
              runtimeTarget={card.workspacePortTarget}
            />
          ) : null}
        </>
      ) : null,
    // A rename would name the whole shared folder after one of its tabs.
    onRenameWorkspaceTitle:
      affiliateListMode || card.tab?.inSharedFolder ? undefined : card.handleRenameTitle,
    onEditIssue: affiliateListMode ? undefined : card.handleEditIssue,
    onEditComment: affiliateListMode ? undefined : card.handleEditComment,
    onOpenGitHubIssueInOrca:
      hoverIssue && 'url' in hoverIssue && hoverIssue.url
        ? card.handleOpenGitHubIssueInOrca
        : undefined,
    onOpenIssueInBrowser:
      hoverIssue && 'url' in hoverIssue && hoverIssue.url
        ? card.handleOpenIssueInBrowser
        : undefined,
    onOpenLinearIssueInOrca: card.linearIssue?.url ? card.handleOpenLinearIssueInOrca : undefined,
    onOpenReviewInOrca: repo ? card.handleOpenReviewInOrca : undefined,
    onOpenReviewInBrowser: hoverReview?.url ? card.handleOpenReviewInBrowser : undefined,
    onOpenAutomation: affiliateListMode ? undefined : card.handleOpenAutomation,
    onOpenAutomationRun: affiliateListMode ? undefined : card.handleOpenAutomationRun,
    onUnlinkReview: canUnlink(card) ? card.handleUnlinkReview : undefined
  }
}

/** The hover card over a card's identity (title and meta row). */
export function WorktreeCardIdentityHover({
  card,
  branchName,
  workspaceTitle,
  closed = false,
  children
}: {
  card: WorktreeCardController
  branchName: string | undefined
  workspaceTitle: string | undefined
  /** Drops open requests, e.g. while the title is being renamed, without unmounting the title. */
  closed?: boolean
  children: React.ReactElement<React.RefAttributes<HTMLElement>>
}): React.JSX.Element {
  const identityRef = React.useRef<HTMLElement>(null)
  const ref = useComposedRefs(children.props.ref, identityRef)
  const hoverControl = card.detailsHoverControl
  return (
    <WorktreeCardDetailsHover
      {...identityHoverContent(card, { branchName, workspaceTitle })}
      hoverControl={{
        ...hoverControl,
        handleHoverOpenChange: (open) => {
          if (open && closed) {
            return
          }
          if (
            !open ||
            !identityRef.current?.querySelector(
              // Why: an indicator may wrap its focusable control, e.g. the PR icon's link.
              '[data-worktree-card-identity-indicator]:hover, [data-worktree-card-identity-indicator]:focus-visible, [data-worktree-card-identity-indicator] :focus-visible'
            )
          ) {
            hoverControl.handleHoverOpenChange(open)
          }
        }
      }}
    >
      {React.cloneElement(children, { ref })}
    </WorktreeCardDetailsHover>
  )
}

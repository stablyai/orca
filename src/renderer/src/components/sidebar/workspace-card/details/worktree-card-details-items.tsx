import React from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { getReadonlyWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { WorktreeCardDetailsHover } from './WorktreeCardMeta'
import { WorktreeCardMetaBadges } from '../metadata/WorktreeCardMetaBadges'
import { WorktreeCardPortsDetails, WorktreeCardPortsTrigger } from './WorktreeCardPorts'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { WorktreeCardLineActivity } from './worktree-card-line-activity'

const EMPTY_ATTACHMENTS: readonly WorkspaceAttachment[] = []

/** Ports and linked-item badges; the new card style keeps reviews beside the title.
 *  Why an element, not a component: hover triggers merge their props onto this exact div. */
export function renderWorktreeCardIndicators(
  card: WorktreeCardController
): React.ReactElement | null {
  const {
    worktree,
    hasDetails,
    showPR,
    showIssue,
    newCardStyle,
    newCardStyleV2,
    reviewInStatusLane,
    compactLine
  } = card
  // A bot's worker line has no room for ports or branch/PR marks; its hover card lists them.
  const hasPorts = card.hasPorts && !compactLine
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
  const showReviewsInBadges = showPR && !compactLine && (!reviewInStatusLane || reviewCount > 1)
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
      {hasPorts && <WorktreeCardPortsTrigger ports={card.workspacePorts} worktree={worktree} />}
      {hasDetails && (
        <WorktreeCardMetaBadges
          linkedItemCount={detailItemCount}
          referenceItems={referenceItems ?? EMPTY_ATTACHMENTS}
          referenceDetails={card.referenceDetails}
          issue={card.metaIssue}
          linearIssue={card.metaLinearIssue}
          jiraIssue={card.metaJiraIssue}
          review={newCardStyle || compactLine ? null : card.metaReview}
          comment={card.metaComment}
          automationProvenance={card.metaAutomationProvenance}
          cliProvenance={card.metaCliProvenance}
          bot={card.metaBot}
          className="ml-0 pr-0"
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
          <WorktreeCardPortsDetails ports={workspacePorts} worktree={worktree} />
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
  const { worktree, repo, affiliateListMode, hoverIssue, hoverReview, workspacePorts } = card
  const identityRef = React.useRef<HTMLElement>(null)
  const ref = useComposedRefs(children.props.ref, identityRef)
  const hoverControl = card.detailsHoverControl
  return (
    <WorktreeCardDetailsHover
      workspace={worktree}
      referenceDetails={card.referenceDetails}
      onManageLinks={affiliateListMode ? undefined : card.handleManageLinks}
      issue={hoverIssue}
      linearIssue={card.hoverLinearIssue}
      jiraIssue={card.hoverJiraIssue}
      review={hoverReview}
      comment={card.hoverComment}
      automationProvenance={card.metaAutomationProvenance}
      cliProvenance={card.metaCliProvenance}
      bot={card.metaBot}
      autoNameFailure={card.autoNameFailure}
      branchName={branchName}
      workspaceTitle={workspaceTitle}
      workspaceTitleRenameDisabled={card.isDeleting || affiliateListMode}
      detailsAfter={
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
            {workspacePorts.length > 0 || worktree.workspaceUrl ? (
              <WorktreeCardPortsDetails ports={workspacePorts} worktree={worktree} />
            ) : null}
          </>
        ) : null
      }
      openDelay={100}
      hoverControl={{
        ...hoverControl,
        handleHoverOpenChange: (open) => {
          if (open && closed) {
            return
          }
          if (
            !open ||
            !identityRef.current?.querySelector(
              '[data-worktree-card-identity-indicator]:hover, [data-worktree-card-identity-indicator]:focus-visible'
            )
          ) {
            hoverControl.handleHoverOpenChange(open)
          }
        }
      }}
      onRenameWorkspaceTitle={affiliateListMode ? undefined : card.handleRenameTitle}
      onEditIssue={affiliateListMode ? undefined : card.handleEditIssue}
      onEditComment={affiliateListMode ? undefined : card.handleEditComment}
      onOpenGitHubIssueInOrca={
        hoverIssue && 'url' in hoverIssue && hoverIssue.url
          ? card.handleOpenGitHubIssueInOrca
          : undefined
      }
      onOpenIssueInBrowser={
        hoverIssue && 'url' in hoverIssue && hoverIssue.url
          ? card.handleOpenIssueInBrowser
          : undefined
      }
      onOpenLinearIssueInOrca={card.linearIssue?.url ? card.handleOpenLinearIssueInOrca : undefined}
      onOpenReviewInOrca={repo ? card.handleOpenReviewInOrca : undefined}
      onOpenReviewInBrowser={hoverReview?.url ? card.handleOpenReviewInBrowser : undefined}
      onOpenAutomation={affiliateListMode ? undefined : card.handleOpenAutomation}
      onOpenAutomationRun={affiliateListMode ? undefined : card.handleOpenAutomationRun}
      onUnlinkReview={canUnlink(card) ? card.handleUnlinkReview : undefined}
    >
      {React.cloneElement(children, { ref })}
    </WorktreeCardDetailsHover>
  )
}

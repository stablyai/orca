import React from 'react'
import { useWslHostDistro, WslHostMark } from '@/components/wsl-host-mark/WslHostMark'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import CacheTimer from '../activity/CacheTimer'
import { TruncatedSidebarLabel } from '../../../ui/truncated-sidebar-label'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import {
  WorktreeCardDeleteQuickAction,
  WorktreeCardDetachedHeadBadge,
  WorktreeCardPrimaryBadge,
  WorktreeCardPrimaryStar,
  WorktreeCardProjectNameBadge,
  WorktreeCardRepoChip,
  WorktreeCardRuntimeHostMark,
  WorktreeCardSparseBadge
} from '../identity/worktree-card-header-items'
import { WorktreeCardNotificationsMutedBadge } from '../identity/WorktreeCardNotificationsMutedBadge'
import { WorktreeCardWslBridgeOfflineBadge } from '../identity/WorktreeCardWslBridgeOfflineBadge'
import { Badge } from '@/components/ui/badge'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

const LazyAutoNameFailedIndicator = lazyWithRetry(
  () =>
    import('../identity/AutoNameFailedIndicator').then((module) => ({
      default: module.AutoNameFailedIndicator
    })),
  { reloadKey: 'auto-name-failed-indicator' }
)

const LazyWorktreeCardSshHostControl = lazyWithRetry(
  () =>
    import('../host/WorktreeCardSshHostControl').then((module) => ({
      default: module.WorktreeCardSshHostControl
    })),
  { reloadKey: 'worktree-card-ssh-host-control' }
)
import {
  WorktreeCardConflictBadge,
  WorktreeCardFolderPath
} from '../metadata/worktree-card-meta-items'
import { WorktreeHostContextBadge } from '../host/WorktreeHostContextBadge'
import { WorktreeTitleInlineRename } from '../identity/WorktreeTitleInlineRename'
import { WorktreeCardPluginBadges } from '../plugin-badges/WorktreeCardPluginBadges'
import {
  useWorktreeCardRolledUpUnread,
  useWorktreeCardTitleStatus
} from '../surface/worktree-card-title-status'
import { WorktreeCardLineAgent } from '../surface/WorktreeCardLineAgent'
import { WorktreeCardLineEnd, worktreeLineMark } from '../surface/WorktreeCardLineEnd'
import { WorktreeCardTitleStatus } from '../surface/worktree-card-title-status-row'
import { ReviewIcon } from '@/components/github/review-status-icon'
import { getReviewStatusLabel, STALE_REVIEW_SHIMMER } from '../review/worktree-review-presentation'
import { useWslHostOffForRepo } from '../review/use-wsl-host-off-review'
import { WorktreeReferenceStack } from '../review/WorktreeReferenceStack'
import { getWorktreeCardTitleReview } from '../review/worktree-card-title-review'
import { isStoredLinkForReview } from '../review/workspace-hover-attachments'
import { MetadataActionIcon } from '../metadata/WorktreeCardMetadataControls'
import { WorktreeCardReferenceDetailsHover } from '../details/worktree-card-details-items'
import { getReadonlyWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { cardElement } from './card-template-compiler'

type Card = WorktreeCardController
const part = cardElement<Card>

// Why: a parent hover card already shows the full title, so the title skips its own tooltip.
const withoutTitleTooltip = (title: React.ReactElement): React.ReactElement => title

function CardTitle({
  props,
  card
}: {
  props: Readonly<Record<string, unknown>>
  card: Card
}): React.JSX.Element {
  const { affiliateListMode } = card
  const isWindowMarker = Boolean(card.windowMarkerOwnerKey || card.windowMarkerLabel)
  // Bold and the unread dot are one signal: any unread the card speaks for, its own or a hidden one.
  const rolledUpUnread = useWorktreeCardRolledUpUnread()
  const unread = !isWindowMarker && (card.showUnreadEmphasis || rolledUpUnread)
  const quietLine = worktreeLineMark(useWorktreeCardTitleStatus()) === null && card.compactLine
  return (
    <WorktreeTitleInlineRename
      displayName={card.visibleCardTitle}
      renameFrom={card.lineTask ? card.worktree.displayName : undefined}
      disabled={card.isDeleting || affiliateListMode}
      showUnreadEmphasis={unread}
      dimReadTitle={!isWindowMarker && props.dimWhenRead === true && !card.isActiveSurface}
      className={cn(
        card.compactLine ? 'text-xs leading-5' : 'text-[13px] leading-5',
        quietLine && !unread && !card.isActiveSurface && 'text-muted-foreground'
      )}
      editingClassName="flex-1"
      titleWrapper={props.tooltip === false ? withoutTitleTooltip : undefined}
      onEditingChange={affiliateListMode ? undefined : card.setTitleRenaming}
      onRename={card.handleRenameTitle}
      beginEditing={!affiliateListMode && card.shouldBeginRename}
      onBeginEditingConsumed={
        affiliateListMode ? undefined : () => card.setRenamingWorktreeId(null)
      }
    />
  )
}

function CardLineAgent({ card }: { card: Card }): React.JSX.Element | null {
  const status = useWorktreeCardTitleStatus()
  return status ? <WorktreeCardLineAgent card={card} status={status} /> : null
}

function CardLineEnd({ card }: { card: Card }): React.JSX.Element | null {
  const status = useWorktreeCardTitleStatus()
  return status ? <WorktreeCardLineEnd card={card} status={status} /> : null
}

function sshControl(props: Readonly<Record<string, unknown>>, card: Card): React.ReactNode {
  const { repo } = card
  if (!repo?.connectionId) {
    return null
  }
  return (
    <React.Suspense fallback={null}>
      <LazyWorktreeCardSshHostControl
        targetId={repo.connectionId}
        targetLabel={card.sshTargetLabel || repo.displayName}
        status={card.sshStatus}
        targetRemoved={card.sshTargetRemoved}
        sshOwnerEnvironmentId={card.sshOwnerEnvironmentId}
        iconOnly={props.iconOnly === true}
        onPointerDown={card.stopQuickActionPointerPropagation}
      />
    </React.Suspense>
  )
}

function CardHostBadge({
  card,
  label,
  dropAtNarrow = false
}: {
  card: Card
  label: string
  dropAtNarrow?: boolean
}): React.JSX.Element {
  const wslDistro = useWslHostDistro(getWorktreeExecutionHostId(card.worktree, card.repo))
  return (
    <span
      data-worktree-card-host-badge=""
      data-drop-at-narrow={dropAtNarrow ? '' : undefined}
      className={cn('inline-flex shrink-0', dropAtNarrow && '@max-[260px]/card-body:hidden')}
    >
      {wslDistro ? <WslHostMark distro={wslDistro} /> : <WorktreeHostContextBadge label={label} />}
    </span>
  )
}

function sidebarLabel(text: string, tooltip: unknown): React.ReactNode {
  return (
    <TruncatedSidebarLabel
      text={text}
      variant="meta"
      // Why: a whole-card hover already shows the full identity; a nested tooltip would compete.
      tooltipEnabled={tooltip !== false}
    />
  )
}

function CardTitlePrSlot({
  card,
  hasHoverDetails,
  flushEnd
}: {
  card: Card
  hasHoverDetails: boolean
  flushEnd: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const reviewStale = useWslHostOffForRepo(card.repo)
  const attachments = getReadonlyWorkspaceAttachments(card.worktree)
  let reviewItems: WorkspaceAttachment[] | null = null
  for (let index = 0; index < attachments.length; index += 1) {
    if (attachments[index].type !== 'issue') {
      if (reviewItems === null) {
        reviewItems = []
      }
      reviewItems.push(attachments[index])
    }
  }
  const titleReview = reviewItems
    ? getWorktreeCardTitleReview(reviewItems, card.referenceDetails, card.hoverReview)
    : card.statusLaneReview
  if (!reviewItems && !titleReview) {
    return null
  }
  const staleProps = reviewStale
    ? { ref: observeOffscreenAnimation, onAnimationStart: handleShimmerAnimationStart }
    : undefined
  const slotClassName = cn(
    'inline-flex shrink-0 items-center',
    flushEnd ? '-mr-1.5 min-w-6 justify-center' : 'min-w-4 justify-end'
  )
  if (reviewItems && !titleReview) {
    return (
      <WorktreeCardReferenceDetailsHover
        card={card}
        hasHoverDetails={hasHoverDetails}
        linkedItems="reviews"
      >
        <span
          {...staleProps}
          tabIndex={0}
          data-worktree-title-pr-slot=""
          className={cn(
            slotClassName,
            'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
            flushEnd && '-my-0.5 py-0.5 focus-visible:ring-inset'
          )}
        >
          <span className={cn('inline-flex items-center', reviewStale && STALE_REVIEW_SHIMMER)}>
            <WorktreeReferenceStack items={reviewItems} details={card.referenceDetails} />
          </span>
          {reviewStale ? (
            <span className="sr-only">
              {t('workspace.links.lastKnownStatus', 'Last known status')}
            </span>
          ) : null}
        </span>
      </WorktreeCardReferenceDetailsHover>
    )
  }
  const baseLabel = getReviewStatusLabel(titleReview!, t)
  const label = reviewStale
    ? `${baseLabel} · ${t('workspace.links.lastKnownStatus', 'Last known status')}`
    : baseLabel
  // Why: when the title shows a live review that is not the stored link, the hover lists both so
  // each row's Unlink acts on its own review.
  const titleIsUnstoredLiveReview =
    reviewItems !== null &&
    !isStoredLinkForReview(reviewItems[0], titleReview!, card.referenceDetails)
  return (
    <WorktreeCardReferenceDetailsHover
      card={card}
      hasHoverDetails={hasHoverDetails}
      review={titleReview}
      reviewItem={reviewItems && !titleIsUnstoredLiveReview ? reviewItems[0] : null}
      linkedItems={titleIsUnstoredLiveReview ? 'reviews' : false}
    >
      <span
        {...staleProps}
        data-worktree-title-pr-slot=""
        className={slotClassName}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onAuxClick={(event) => event.stopPropagation()}
      >
        <MetadataActionIcon
          label={label}
          href={titleReview!.url}
          workspaceId={card.worktree.id}
          tooltip={false}
        >
          <ReviewIcon
            review={titleReview!}
            className={cn('size-3.5 shrink-0', reviewStale && STALE_REVIEW_SHIMMER)}
          />
        </MetadataActionIcon>
      </span>
    </WorktreeCardReferenceDetailsHover>
  )
}

export const CARD_IDENTITY_PARTS = {
  Title: part(['dimWhenRead', 'tooltip'], (props, _children, card) => (
    <>
      <CardTitle props={props} card={card} />
      {card.pinnedFolderGroupName &&
        !card.titleRenaming &&
        card.settings?.worktreeCardProjectName !== false && (
          <Badge variant="projectName" className="max-w-[40%]">
            <span dir="auto" className="min-w-0 truncate">
              {card.pinnedFolderGroupName}
            </span>
          </Badge>
        )}
    </>
  )),
  LineAgent: part([], (_props, _children, card) => <CardLineAgent card={card} />),
  TitleStatus: part([], (_props, _children, card) =>
    card.compactLine ? <CardLineEnd card={card} /> : <WorktreeCardTitleStatus />
  ),
  TitlePrSlot: part(['hasHoverDetails', 'flushEnd'], (props, _children, card) => (
    <CardTitlePrSlot
      card={card}
      hasHoverDetails={props.hasHoverDetails === true}
      flushEnd={props.flushEnd === true}
    />
  )),
  WindowMarkerIcon: part([], (_props, _children, card) =>
    card.windowMarkerOwnerKey ? (
      <WindowMarkerBadge windowKey={card.windowMarkerOwnerKey} variant="icon" />
    ) : null
  ),
  RepoChip: part(['hasHoverDetails'], (props, _children, card) =>
    card.repo ? (
      <WorktreeCardRepoChip
        repo={card.repo}
        card={card}
        hasHoverDetails={props.hasHoverDetails === true}
      />
    ) : null
  ),
  ProjectNameBadge: part(['hasHoverDetails'], (props, _children, card) =>
    card.repo ? (
      <WorktreeCardProjectNameBadge
        repo={card.repo}
        card={card}
        hasHoverDetails={props.hasHoverDetails === true}
      />
    ) : null
  ),
  SshControl: part(['iconOnly'], (props, _children, card) => sshControl(props, card)),
  RuntimeHostMark: part(['narrowOnly'], (props, _children, card) => (
    <WorktreeCardRuntimeHostMark
      hostId={card.runtimeHostId}
      disconnected={card.isRuntimeDisconnected}
      hostLabel={card.runtimeHostLabel}
      className={
        props.narrowOnly === true ? 'hidden @max-[260px]/card-body:inline-flex' : undefined
      }
    />
  )),
  RenameError: part([], (_props, _children, card) =>
    card.autoNameFailure ? (
      <React.Suspense fallback={null}>
        <LazyAutoNameFailedIndicator
          card={card}
          failure={card.autoNameFailure}
          onPointerDown={card.stopQuickActionPointerPropagation}
        />
      </React.Suspense>
    ) : null
  ),
  PluginBadges: part([], (_props, _children, card) => (
    <WorktreeCardPluginBadges
      worktree={card.worktree}
      repo={card.repo}
      isActive={card.isActive}
      onPointerDown={card.stopQuickActionPointerPropagation}
    />
  )),
  PrimaryBadge: part(['hasHoverDetails'], (props, _children, card) => (
    <WorktreeCardPrimaryBadge card={card} hasHoverDetails={props.hasHoverDetails === true} />
  )),
  PrimaryStar: part([], () => <WorktreeCardPrimaryStar />),
  SparseBadge: part(['hasHoverDetails'], (props, _children, card) => (
    <WorktreeCardSparseBadge
      card={card}
      hasHoverDetails={props.hasHoverDetails === true}
      directories={card.worktree.sparseDirectories}
    />
  )),
  NotificationsMuted: part([], (_props, _children, card) => (
    <WorktreeCardNotificationsMutedBadge worktreeId={card.worktree.id} />
  )),
  WslBridgeOffline: part([], (_props, _children, card) => (
    <WorktreeCardWslBridgeOfflineBadge repo={card.repo} path={card.worktree.path} />
  )),
  DeleteQuickAction: part([], (_props, _children, card) => (
    <WorktreeCardDeleteQuickAction
      onPointerDown={card.stopQuickActionPointerPropagation}
      onClick={card.handleWorkspaceQuickAction}
    />
  )),
  MetaRepoBadge: part(['hasHoverDetails'], (props, _children, card) =>
    card.repo ? (
      <WorktreeCardRepoChip
        repo={card.repo}
        card={card}
        hasHoverDetails={props.hasHoverDetails === true}
      />
    ) : null
  ),
  HostBadge: part(['label', 'dropAtNarrow'], (props, _children, card) => (
    <CardHostBadge
      card={card}
      label={typeof props.label === 'string' ? props.label : ''}
      dropAtNarrow={props.dropAtNarrow === true}
    />
  )),
  Branch: part(['tooltip'], (props, _children, card) => sidebarLabel(card.branch, props.tooltip)),
  IdentityLabel: part(['tooltip'], (props, _children, card) =>
    card.identityDisplay ? (
      <span
        data-worktree-card-branch-slot=""
        className="group/branch @container/branch min-w-0 flex-1 not-first:-ml-1.5"
      >
        <span className="block min-w-0 group-not-first/branch:pl-1.5 group-first/branch:@max-[32px]/branch:hidden group-not-first/branch:@max-[38px]/branch:hidden">
          {sidebarLabel(card.identityDisplay, props.tooltip)}
        </span>
      </span>
    ) : null
  ),
  FolderPath: part([], (_props, _children, { worktree }) => (
    <WorktreeCardFolderPath path={worktree.path} />
  )),
  DetachedHead: part(['hasHoverDetails'], (props, _children, card) =>
    card.detachedHeadDisplay ? (
      <WorktreeCardDetachedHeadBadge
        card={card}
        hasHoverDetails={props.hasHoverDetails === true}
        display={card.detachedHeadDisplay}
      />
    ) : null
  ),
  ConflictBadge: part([], (_props, _children, { conflictOperation }) =>
    conflictOperation ? <WorktreeCardConflictBadge operation={conflictOperation} /> : null
  ),
  CacheTimer: part([], (_props, _children, { cacheStartedAt, cacheTtlMs }) =>
    cacheStartedAt != null ? <CacheTimer startedAt={cacheStartedAt} ttlMs={cacheTtlMs} /> : null
  )
}

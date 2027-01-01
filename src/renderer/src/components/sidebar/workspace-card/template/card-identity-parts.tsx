import React from 'react'
import CacheTimer from '../activity/CacheTimer'
import { TruncatedSidebarLabel } from '../../../ui/truncated-sidebar-label'
import { TabFace } from '../../threads/unified/TabFace'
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
import { CardHostBadge } from '../host/CardHostBadge'
import { WorktreeTitleInlineRename } from '../identity/WorktreeTitleInlineRename'
import {
  useWorktreeCardRolledUpUnread,
  useWorktreeCardTitleStatus
} from '../surface/worktree-card-title-status'
import { WorktreeCardLineAgent } from '../surface/WorktreeCardLineAgent'
import {
  WorktreeCardLineProject,
  WorktreeCardLineProjectName
} from '../surface/WorktreeCardLineProject'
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
import { getReadonlyWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachment } from '#shared/worktree/types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { cardElement } from './card-template-compiler'

type Card = WorktreeCardController
const part = cardElement<Card>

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
  const unread = card.showUnreadEmphasis || rolledUpUnread
  const quietLine = worktreeLineMark(useWorktreeCardTitleStatus()) === null && card.compactLine
  const dimReadTitle = !isWindowMarker && props.dimWhenRead === true && !card.isActiveSurface
  const title = (
    <WorktreeTitleInlineRename
      displayName={card.visibleCardTitle}
      renameFrom={card.lineTask ? card.worktree.displayName : undefined}
      disabled={card.isDeleting || affiliateListMode}
      showUnreadEmphasis={unread}
      dimReadTitle={dimReadTitle}
      className={cn(
        card.compactLine ? 'text-xs leading-5' : 'text-[13px] leading-5',
        quietLine && !unread && !card.isActiveSurface && 'text-muted-foreground'
      )}
      editingClassName="flex-1"
      tooltipSide={props.tooltip === 'top' ? 'top' : 'right'}
      titleWrapper={props.tooltip === false ? withoutTitleTooltip : undefined}
      onEditingChange={affiliateListMode ? undefined : card.setTitleRenaming}
      onRename={card.handleRenameTitle}
      beginEditing={!affiliateListMode && card.shouldBeginRename}
      onBeginEditingConsumed={
        affiliateListMode ? undefined : () => card.setRenamingWorktreeId(null)
      }
    />
  )
  if (!card.titleProjectName) {
    return title
  }
  const projectClass = cn(
    'inline-flex min-w-0 items-center text-[13px] leading-5',
    unread
      ? 'font-semibold text-foreground'
      : dimReadTitle
        ? 'text-foreground/80'
        : 'text-foreground'
  )
  return (
    <span
      className={cn(
        'grid min-w-0 grid-flow-col items-center gap-1',
        card.titleRenaming && 'flex-1'
      )}
    >
      {!card.titleRenaming && (
        <>
          {card.repo ? (
            <WorktreeCardProjectNameBadge
              repo={card.repo}
              card={card}
              titleClassName={projectClass}
              hasHoverDetails={props.tooltip === 'top'}
            />
          ) : (
            <span className={projectClass}>
              <span dir="auto" className="truncate">
                {card.titleProjectName}
              </span>
            </span>
          )}
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
        </>
      )}
      {title}
    </span>
  )
}

/** A tab's icon and name, in the title's place and type. */
function CardTabTitle({ card }: { card: Card }): React.JSX.Element | null {
  const rolledUpUnread = useWorktreeCardRolledUpUnread()
  const unread = card.showUnreadEmphasis || rolledUpUnread
  return card.tab ? (
    <TabFace tab={card.tab.tab}>
      {({ icon, title, mark }) => (
        <>
          {/* A press bubbles to the card, which opens the tab. */}
          <button
            type="button"
            // Focus belongs to the tab this opens; kept here, it would hold the close button open.
            onMouseDown={(event) => event.preventDefault()}
            className={cn(
              'flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm text-left text-[13px] leading-5 outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring',
              unread ? 'font-semibold' : 'font-normal',
              unread || card.isActiveSurface ? 'text-foreground' : 'text-foreground/80'
            )}
          >
            <span aria-hidden className="ml-px inline-flex size-3 shrink-0 text-muted-foreground">
              {icon}
            </span>
            <span className="min-w-0 truncate">{title}</span>
          </button>
          {mark}
        </>
      )}
    </TabFace>
  ) : null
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

function sidebarLabel(text: string, tooltip: unknown): React.ReactNode {
  return (
    <TruncatedSidebarLabel
      text={text}
      variant="meta"
      tooltipSide={tooltip === 'bottom' ? 'bottom' : 'right'}
      tooltipSideOffset={tooltip === 'bottom' ? 4 : 8}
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
  TabTitle: part([], (_props, _children, card) => <CardTabTitle card={card} />),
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
  LineProject: part([], (_props, _children, card) => (
    <WorktreeCardLineProject worktree={card.worktree} />
  )),
  LineProjectName: part([], (_props, _children, card) => (
    <WorktreeCardLineProjectName worktree={card.worktree} />
  )),
  TitleStatus: part([], (_props, _children, card) =>
    card.compactLine ? (
      <CardLineEnd card={card} />
    ) : (
      <WorktreeCardTitleStatus moved={Boolean(card.windowMarkerOwnerKey)} />
    )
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
      // A bot's row already shows its own computer, so its lines there mark only trouble.
      hideWhenConnected={card.runtimeHostId === card.lineOwnerHostId}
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
    <WorktreeCardWslBridgeOfflineBadge
      repo={card.repo}
      worktree={card.worktree}
      markInHeader={card.offlineMarkInHeader === true}
    />
  )),
  DeleteQuickAction: part([], (_props, _children, card) => (
    <WorktreeCardDeleteQuickAction
      thread={card.isThread}
      onPointerDown={card.stopQuickActionPointerPropagation}
      onClick={card.handleWorkspaceQuickAction}
      closesTab={card.tab !== undefined}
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

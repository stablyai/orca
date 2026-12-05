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
  WorktreeCardRepoChip,
  WorktreeCardRuntimeHostMark,
  WorktreeCardSparseBadge
} from '../identity/worktree-card-header-items'
import { WorktreeCardNotificationsMutedBadge } from '../identity/WorktreeCardNotificationsMutedBadge'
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
import { useWorktreeCardRolledUpUnread } from '../surface/worktree-card-title-status'
import { WorktreeCardTitleStatus } from '../surface/worktree-card-title-status-row'
import {
  getReviewStatusLabel,
  ReviewIcon,
  STALE_REVIEW_SHIMMER
} from '../review/worktree-review-presentation'
import { useWslHostOffForRepo } from '../review/use-wsl-host-off-review'
import { WorktreeReferenceStack } from '../review/WorktreeReferenceStack'
import { workspaceReferenceReview } from '../review/workspace-reference-details'
import { MetadataActionIcon } from '../metadata/WorktreeCardMetadataControls'
import { getReadonlyWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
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
  // Bold and the unread dot are one signal: any unread the card speaks for, its own or a hidden one.
  const rolledUpUnread = useWorktreeCardRolledUpUnread()
  return (
    <WorktreeTitleInlineRename
      displayName={card.visibleCardTitle}
      disabled={card.isDeleting || affiliateListMode}
      showUnreadEmphasis={card.showUnreadEmphasis || rolledUpUnread}
      dimReadTitle={props.dimWhenRead === true && !card.isActiveSurface}
      className={cn(
        'text-[13px] leading-5',
        // The title takes its full width before the branch gets any, and keeps some beside badges.
        card.singleLineV2 && !card.titleRenaming && 'max-w-max grow-[999] basis-14'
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
  inline
}: {
  card: Card
  label: string
  /** On the title row: 'fill' takes all the width the title leaves, 'fit' shares it with the branch. */
  inline?: 'fill' | 'fit'
}): React.JSX.Element {
  const wslDistro = useWslHostDistro(getWorktreeExecutionHostId(card.worktree, card.repo))
  if (wslDistro) {
    const mark = <WslHostMark distro={wslDistro} />
    return inline === 'fill' ? <span className="ml-auto inline-flex shrink-0">{mark}</span> : mark
  }
  if (!inline) {
    return <WorktreeHostContextBadge label={label} />
  }
  return (
    // The badge wraps below the zero-width item, out of view, rather than shrink to a sliver.
    <span
      className={cn(
        'flex h-4 min-w-0 grow-[50] basis-0 flex-wrap justify-end overflow-hidden',
        inline === 'fit' && 'max-w-max'
      )}
    >
      <span className="h-4 w-0" />
      <span className="flex h-4 min-w-0 max-w-max grow basis-12">
        <WorktreeHostContextBadge label={label} className="shrink" />
      </span>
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

function CardTitlePrSlot({ card }: { card: Card }): React.JSX.Element | null {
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
  const singleReviewItem = reviewItems?.length === 1 ? reviewItems[0] : null
  const linkedReview = singleReviewItem
    ? workspaceReferenceReview(
        singleReviewItem,
        card.referenceDetails?.[getWorkspaceAttachmentKey(singleReviewItem)]
      )
    : null
  const titleReview = reviewItems
    ? linkedReview?.url
      ? linkedReview
      : null
    : card.statusLaneReview
  if (!reviewItems && !titleReview) {
    return null
  }
  const staleProps = reviewStale
    ? { ref: observeOffscreenAnimation, onAnimationStart: handleShimmerAnimationStart }
    : undefined
  if (reviewItems && !titleReview) {
    return (
      <span
        {...staleProps}
        data-worktree-title-pr-slot=""
        className="inline-flex min-w-4 shrink-0 items-center justify-end"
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
    )
  }
  const baseLabel = getReviewStatusLabel(titleReview!, t)
  const label = reviewStale
    ? `${baseLabel} · ${t('workspace.links.lastKnownStatus', 'Last known status')}`
    : baseLabel
  return (
    <span
      {...staleProps}
      data-worktree-title-pr-slot=""
      className="inline-flex min-w-4 shrink-0 items-center justify-end"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onAuxClick={(event) => event.stopPropagation()}
    >
      <MetadataActionIcon label={label} href={titleReview!.url} workspaceId={card.worktree.id}>
        <ReviewIcon
          review={titleReview!}
          className={cn('size-3.5 shrink-0', reviewStale && STALE_REVIEW_SHIMMER)}
        />
      </MetadataActionIcon>
    </span>
  )
}

export const CARD_IDENTITY_PARTS = {
  Title: part(['dimWhenRead', 'tooltip'], (props, _children, card) => (
    <CardTitle props={props} card={card} />
  )),
  TitleStatus: part(['crowded'], (props) => (
    <WorktreeCardTitleStatus crowded={props.crowded === true} />
  )),
  TitlePrSlot: part([], (_props, _children, card) => <CardTitlePrSlot card={card} />),
  RepoChip: part(['hasHoverDetails'], (props, _children, card) =>
    card.repo ? (
      <WorktreeCardRepoChip
        repo={card.repo}
        card={card}
        hasHoverDetails={props.hasHoverDetails === true}
      />
    ) : null
  ),
  SshControl: part(['iconOnly'], (props, _children, card) => sshControl(props, card)),
  RuntimeHostMark: part([], (_props, _children, card) => (
    <WorktreeCardRuntimeHostMark
      disconnected={card.isRuntimeDisconnected}
      hostLabel={card.runtimeHostLabel}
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
  NotificationsMuted: part([], (_props, _children, { worktree }) => (
    <WorktreeCardNotificationsMutedBadge worktreeId={worktree.id} />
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
  HostBadge: part(['label', 'inline'], (props, _children, card) => (
    <CardHostBadge
      card={card}
      label={typeof props.label === 'string' ? props.label : ''}
      inline={props.inline === 'fill' || props.inline === 'fit' ? props.inline : undefined}
    />
  )),
  Branch: part(['tooltip'], (props, _children, card) => sidebarLabel(card.branch, props.tooltip)),
  IdentityLabel: part(['tooltip', 'inline'], (props, _children, card) => {
    if (!card.identityDisplay) {
      return null
    }
    const label = sidebarLabel(card.identityDisplay, props.tooltip)
    return props.inline === true ? (
      // On the title row it takes leftover width, and hides rather than show a letter or two.
      <span className="@container/inline-identity flex min-w-0 flex-1 items-center">
        <span className="flex min-w-0 @max-[2.5rem]/inline-identity:hidden">{label}</span>
      </span>
    ) : (
      label
    )
  }),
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
  ConflictBadge: part(['compact'], (props, _children, { conflictOperation }) =>
    conflictOperation ? (
      <WorktreeCardConflictBadge operation={conflictOperation} compact={props.compact === true} />
    ) : null
  ),
  CacheTimer: part([], (_props, _children, { cacheStartedAt, cacheTtlMs }) =>
    cacheStartedAt != null ? <CacheTimer startedAt={cacheStartedAt} ttlMs={cacheTtlMs} /> : null
  )
}

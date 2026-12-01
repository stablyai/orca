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
import {
  useWorktreeCardRolledUpUnread,
  WorktreeCardMetaTime,
  WorktreeCardTitleStatus
} from '../surface/worktree-card-title-status'
import { ReviewIcon } from '../review/worktree-review-presentation'
import { WorktreeReferenceStack } from '../review/WorktreeReferenceStack'
import { getReadonlyWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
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
      className="text-[13px] leading-5"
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

function CardHostBadge({ card, label }: { card: Card; label: string }): React.JSX.Element {
  const wslDistro = useWslHostDistro(getWorktreeExecutionHostId(card.worktree, card.repo))
  return wslDistro ? <WslHostMark distro={wslDistro} /> : <WorktreeHostContextBadge label={label} />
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

export const CARD_IDENTITY_PARTS = {
  Title: part(['dimWhenRead', 'tooltip'], (props, _children, card) => (
    <CardTitle props={props} card={card} />
  )),
  TitleStatus: part(['showTime'], (props) => (
    <WorktreeCardTitleStatus showTime={props.showTime !== false} />
  )),
  TitlePrSlot: part([], (_props, _children, card) => {
    const attachments = getReadonlyWorkspaceAttachments(card.worktree)
    const reviewItems = attachments.filter((item) => item.type !== 'issue')
    if (reviewItems.length > 1) {
      return (
        <span
          data-worktree-title-pr-slot=""
          className="inline-flex min-w-[15px] shrink-0 items-center justify-end"
        >
          <WorktreeReferenceStack items={reviewItems} details={card.referenceDetails} />
        </span>
      )
    }
    if (!card.statusLaneReview) {
      return null
    }
    return (
      <span
        data-worktree-title-pr-slot=""
        className="inline-flex w-[15px] shrink-0 items-center justify-end"
      >
        <ReviewIcon review={card.statusLaneReview} className="size-[13px] shrink-0" />
      </span>
    )
  }),
  MetaTime: part([], () => <WorktreeCardMetaTime />),
  ProjectName: part([], (_props, _children, card) =>
    card.repo ? (
      <span
        data-worktree-project-name=""
        title={card.repo.displayName}
        className="max-w-24 shrink-0 truncate text-2xs font-medium leading-none text-muted-foreground"
      >
        {card.repo.displayName}
      </span>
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
  HostBadge: part(['label'], (props, _children, card) => (
    <CardHostBadge card={card} label={typeof props.label === 'string' ? props.label : ''} />
  )),
  Branch: part(['tooltip'], (props, _children, card) => sidebarLabel(card.branch, props.tooltip)),
  IdentityLabel: part(['tooltip'], (props, _children, card) =>
    card.identityDisplay ? sidebarLabel(card.identityDisplay, props.tooltip) : null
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

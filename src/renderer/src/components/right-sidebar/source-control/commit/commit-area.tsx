import React from 'react'
import {
  ArrowDownUp,
  ArrowUp,
  Check,
  CloudUpload,
  GitPullRequestArrow,
  Plus,
  TriangleAlert
} from 'lucide-react'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  isCommitGloballyBusy,
  isCommitMessageFieldDisabled
} from '#shared/source-control/decisions/source-control-commit-eligibility'
import type { DropdownItem } from '#shared/source-control/dropdown/source-control-dropdown-item-types'
import { CommitActionMenu } from './commit-action-menu'
import type { CommitAreaProps } from './commit-area-types'
import { CommitMessageComposer } from './commit-message-composer'
import { CommitNotices } from './commit-notices'
import { getCommitMessageTextareaRows } from './commit-message-rows'
import type { PrimaryAction } from '@/lib/source-control/actions/source-control-primary-action-types'

// Omit Pull's icon because a down arrow reads as download/save; hoist the map to avoid render allocations.
const PRIMARY_ICONS: Partial<
  Record<
    PrimaryAction['kind'],
    React.ComponentType<{
      className?: string
      'aria-hidden'?: boolean | 'true' | 'false'
    }>
  >
> = {
  commit: Check,
  stage: Plus,
  push: ArrowUp,
  sync: ArrowDownUp,
  publish: CloudUpload,
  create_pr_intent: GitPullRequestArrow,
  create_pr: GitPullRequestArrow
}

/** Spin the primary only for its matching operation; Fetch uses the chevron. */
function primaryActionSpins(action: PrimaryAction, progress: CommitAreaProps['progress']): boolean {
  switch (action.kind) {
    case 'create_pr':
    case 'create_pr_intent':
      return progress.isCreatingPr
    case 'commit':
      return progress.isCommitting
    case 'stage':
      return progress.isStaging
    case 'push':
    case 'publish':
    case 'pull':
    case 'sync': {
      const running = progress.inFlightRemoteOpKind
      const isOwnOperation =
        action.kind === running || (action.kind === 'push' && running === 'force_push')
      return (
        progress.isRemoteOperationActive && isOwnOperation && !action.isWaitingForRemoteOperation
      )
    }
  }
}

/** The notices under the composer that describe the message field, as an aria-describedby list. */
function noticeElementIds(
  notices: CommitAreaProps['notices'],
  divergedTwinsNotice: string | null
): string {
  return [
    notices.commitError ? 'commit-area-error' : null,
    notices.pushRecovery ? 'commit-area-push-error' : null,
    notices.remoteActionError ? 'commit-area-remote-error' : null,
    divergedTwinsNotice ? 'commit-area-diverged-twins' : null,
    notices.createPrIntentNotice ? 'commit-area-create-pr-intent' : null,
    notices.generateError ? 'commit-area-generate-error' : null
  ]
    .filter(Boolean)
    .join(' ')
}

function CommitMenuItem({
  item,
  onSelect
}: {
  item: DropdownItem
  onSelect: CommitAreaProps['onDropdownAction']
}): React.JSX.Element {
  return (
    <DropdownMenuItem
      className="min-h-7"
      aria-disabled={item.disabled || undefined}
      aria-description={item.title}
      variant={item.variant}
      textValue={item.label}
      onSelect={(event) => {
        if (item.disabled) {
          event.preventDefault()
          return
        }
        onSelect(item.kind)
      }}
    >
      <span className={cn('min-w-0 truncate', item.idle && 'text-muted-foreground')}>
        {item.label}
      </span>
      {item.status && (
        <span
          className={cn(
            'ml-auto shrink-0 pl-3 text-2xs whitespace-nowrap tabular-nums',
            item.statusTone === 'warning'
              ? 'text-status-warning-text'
              : item.statusTone === 'active'
                ? 'text-foreground'
                : 'text-muted-foreground'
          )}
        >
          {item.status}
        </span>
      )}
    </DropdownMenuItem>
  )
}

export function CommitArea({
  showComposer,
  commitMessage,
  onCommitMessageChange,
  readiness,
  progress,
  generator,
  primaryAction,
  onPrimaryAction,
  dropdownItems,
  onDropdownAction,
  divergedTwinsNotice,
  notices
}: CommitAreaProps): React.JSX.Element {
  const t = useTranslate()
  const { stagedCount, hasPartiallyStagedChanges, hasUnresolvedConflicts } = readiness
  const { isCommitting, isCreatingPr, isRemoteOperationActive } = progress
  const { isGenerating } = generator
  // Cap rows so long messages scroll internally instead of pushing Commit offscreen.
  const rows = getCommitMessageTextareaRows(commitMessage)
  const showSpinner = primaryActionSpins(primaryAction, progress)
  // Spin the chevron for operations absent from the primary; otherwise no-op Fetch has no immediate feedback.
  const showChevronSpinner =
    (isCommitting || isCreatingPr || isRemoteOperationActive) &&
    !showSpinner &&
    !primaryAction.isWaitingForRemoteOperation
  const PrimaryIcon = PRIMARY_ICONS[primaryAction.kind]
  const hasMessage = commitMessage.trim().length > 0
  const isCommitMessageDisabled = isCommitMessageFieldDisabled({
    stagedCount,
    hasPartiallyStagedChanges,
    hasMessage,
    hasUnresolvedConflicts
  })
  const isBusy = isCommitGloballyBusy({
    isCommitting,
    isRemoteOperationActive,
    isPullRequestOperationActive: isCreatingPr
  })
  const describedBy = noticeElementIds(notices, divergedTwinsNotice)

  // The feature toggle owns visibility; dialogs report config errors, and Create PR intent owns its generation spinner.
  const showGenerate = showComposer && generator.enabled && !progress.isCreatePrIntentInFlight
  let generateTooltip: string | undefined
  if (isGenerating) {
    generateTooltip = t(
      'auto.components.right.sidebar.source.control.commit.area.cc5739bd1d',
      'Generating commit message…'
    )
  } else if (isCommitting) {
    generateTooltip = t(
      'auto.components.right.sidebar.source.control.commit.area.4cbd0cd9d2',
      'Commit in progress…'
    )
  } else if (stagedCount === 0) {
    generateTooltip = t(
      'auto.components.right.sidebar.source.control.commit.area.e7876a2bde',
      'Stage at least one file to generate a message.'
    )
  } else if (hasMessage) {
    generateTooltip = t(
      'auto.components.right.sidebar.source.control.commit.area.0904be2505',
      'Clear the message to regenerate.'
    )
  } else if (!generator.agentConfigured) {
    generateTooltip = t(
      'auto.components.right.sidebar.source.control.commit.area.1ea9ba37aa',
      'Pick an agent in Settings -> Git -> Source Control AI.'
    )
  }
  const isGenerateDisabled =
    isGenerating || isCommitting || stagedCount === 0 || hasMessage || hasUnresolvedConflicts
  const moreCommitAndRemoteActionsLabel = t(
    'auto.components.right.sidebar.SourceControl.cc199ccc5f',
    'More commit and remote actions'
  )
  const dropdownMenuContent = (
    <DropdownMenuContent align="end" className="w-58 max-w-[calc(100vw-1rem)]">
      {dropdownItems.map((entry) =>
        entry.kind === 'separator' ? (
          <DropdownMenuSeparator key={entry.id} />
        ) : (
          <CommitMenuItem key={entry.kind} item={entry} onSelect={onDropdownAction} />
        )
      )}
    </DropdownMenuContent>
  )

  return (
    <div className="px-3 pb-2">
      {showComposer ? (
        <CommitMessageComposer
          rows={rows}
          commitMessage={commitMessage}
          disabled={isCommitMessageDisabled}
          busy={isBusy}
          onCommitMessageChange={onCommitMessageChange}
          describedBy={describedBy}
          showGenerate={showGenerate}
          isGenerating={isGenerating}
          onCancelGenerate={generator.cancel}
          isGenerateDisabled={isGenerateDisabled}
          onGenerate={generator.start}
          generateTooltip={generateTooltip}
        />
      ) : null}
      <CommitActionMenu
        showComposer={showComposer}
        primaryAction={primaryAction}
        PrimaryIcon={PrimaryIcon}
        showSpinner={showSpinner}
        showChevronSpinner={showChevronSpinner}
        moreCommitAndRemoteActionsLabel={moreCommitAndRemoteActionsLabel}
        dropdownMenuContent={dropdownMenuContent}
        onPrimaryAction={onPrimaryAction}
      />
      {divergedTwinsNotice ? (
        <p
          id="commit-area-diverged-twins"
          role="status"
          className="mt-2 flex items-start gap-1 pb-1 text-2xs text-status-warning-text [overflow-wrap:anywhere]"
        >
          <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0">{divergedTwinsNotice}</span>
        </p>
      ) : null}
      <CommitNotices {...notices} />
    </div>
  )
}

import React, { useState } from 'react'
import {
  AlertTriangle,
  ChevronRight,
  CircleCheck,
  CircleX,
  Copy,
  FileText,
  GitBranch,
  RefreshCw,
  Tag,
  Users
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { PRReviewersPanel } from '@/components/pull-request-page/reviewers/panel'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { getGitHubPRReviewerRows } from '../../../../../../shared/github/pull-requests/pr-reviewer-display'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import { buildMergeabilityRecalculationCommands } from './conflict-summary'
import { ChecksPropertyRow } from './pull-request-checks-property-row'
import { copyText } from '../review-data/use-pull-request-sidebar-details'
import type { ChecksPanelActiveContentModel } from './active-content-props'

type Model = Omit<ChecksPanelActiveContentModel, 'titleInputRef'>

export function PropertyRowShell(props: {
  icon: React.ReactNode
  leading?: React.ReactNode
  summary: React.ReactNode
  expandable?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const can = props.expandable ?? true
  return (
    <div>
      <button
        type="button"
        disabled={!can}
        aria-expanded={can ? open : undefined}
        onClick={can ? () => (setOpen(!open), props.onOpenChange?.(!open)) : undefined}
        className={cn(
          'flex min-h-[34px] w-full items-center gap-2.5 rounded-md px-2 py-1 text-left text-[12.5px] transition-colors',
          can && 'cursor-pointer hover:bg-accent/40'
        )}
      >
        <span className="flex w-4 shrink-0 items-center justify-center">{props.icon}</span>
        {props.leading}
        <span className="min-w-0 flex-1">{props.summary}</span>
        {can && (
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground/70 transition-transform',
              open && 'rotate-90'
            )}
          />
        )}
      </button>
      {open && can && <div className="pb-2.5 pl-[34px] pr-2 pt-0.5 text-xs">{props.children}</div>}
    </div>
  )
}

function ConflictPropertyRow({ model }: { model: Model }) {
  const t = useTranslate()
  const {
    files = [],
    commitsBehind: behind = 0,
    baseCommit
  } = model.activeConflictReview?.conflictSummary ?? {}
  const lead =
    files.length > 0
      ? t('pullRequestSidebar.conflictsInFiles', 'Conflicts in {{count}} files', {
          count: files.length,
          defaultValue_one: 'Conflicts in {{count}} file'
        })
      : t(
          'auto.components.rightSidebar.parentPrChecks.rowSummary.mergeConflicts',
          'Merge conflicts'
        )
  const ok = t('pullRequestSidebar.commandsCopied', 'Commands copied')
  const err = t('pullRequestSidebar.copyFailed', 'Could not copy')
  const unavail = t(
    'auto.components.right.sidebar.checks.panel.content.ae8a04ef17',
    'Conflict file details are unavailable'
  )
  return (
    <PropertyRowShell
      icon={<AlertTriangle className="size-3.5 text-status-warning-text" />}
      summary={
        <span className="truncate">
          <span className="font-medium text-status-warning-text">{lead}</span>
          {behind > 0 && (
            <span className="text-muted-foreground">
              {' · '}
              {t('pullRequestSidebar.commitsBehindShort', '{{count}} behind', { count: behind })}
            </span>
          )}
        </span>
      }
    >
      <div className="space-y-1.5">
        {files.length > 0 ? (
          files.map((f) => (
            <div key={f} className="break-all font-mono text-[11.5px] text-foreground">
              {f}
            </div>
          ))
        ) : (
          <div className="text-muted-foreground">{unavail}</div>
        )}
        {baseCommit && (
          <div className="font-mono text-[11px] text-muted-foreground">
            {t('pullRequestSidebar.baseCommit', 'base {{sha}}', { sha: baseCommit })}
          </div>
        )}
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={model.isSyncingBranch}
            onClick={() => void model.handleSyncBranch()}
          >
            <RefreshCw
              className={cn(
                'size-3',
                model.isSyncingBranch && 'animate-spin motion-reduce:animate-none'
              )}
            />
            {t('pullRequestSidebar.updateBranch', 'Update branch')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => copyText(buildMergeabilityRecalculationCommands(), ok, err)}
          >
            <Copy className="size-3" />
            {t('auto.components.right.sidebar.checks.panel.content.084c516efb', 'Copy commands')}
          </Button>
        </div>
      </div>
    </PropertyRowShell>
  )
}

function ReviewersPropertyRow(props: {
  model: Model
  details: GitHubWorkItemDetails | null
  unresolvedCommentCount: number
  onReviewersChanged: () => void
}) {
  const t = useTranslate()
  const { activeReview: review, repo } = props.model
  const item = props.details?.item
  const decision = item?.reviewDecision ?? review?.reviewDecision
  const rows = item
    ? getGitHubPRReviewerRows({
        reviewDecision: decision,
        reviewRequests: item.reviewRequests,
        latestReviews: item.latestReviews
      })
    : []
  const labels = item?.labels ?? []
  const summary =
    decision === 'CHANGES_REQUESTED' || decision === 'APPROVED' ? (
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        {decision === 'APPROVED' ? (
          <CircleCheck className="size-3.5 shrink-0 text-status-success" />
        ) : (
          <CircleX className="size-3.5 shrink-0 text-destructive" />
        )}
        <span
          className={cn(
            'truncate text-foreground',
            decision === 'CHANGES_REQUESTED' && 'font-medium'
          )}
        >
          {decision === 'APPROVED'
            ? t('components.native-chat.notices.autoReviewApproved', 'Approved')
            : t('auto.components.github.pr.merge.state.c606463dc2', 'Changes requested')}
        </span>
        {decision === 'CHANGES_REQUESTED' && props.unresolvedCommentCount > 0 && (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            ·{' '}
            {t('pullRequestSidebar.unresolvedShort', '{{count}} unresolved', {
              count: props.unresolvedCommentCount
            })}
          </span>
        )}
      </span>
    ) : (
      <span className="truncate text-muted-foreground">
        {rows.length > 0 || decision === 'REVIEW_REQUIRED'
          ? t('auto.components.sidebar.WorktreeCardHelpers.checksPending', 'Pending')
          : t('pullRequestSidebar.noReviewers', 'No reviewers')}
      </span>
    )
  return (
    <PropertyRowShell
      icon={<Users className="size-3.5 text-muted-foreground" />}
      leading={
        rows.length > 0 && (
          <span className="flex shrink-0 items-center -space-x-1">
            {rows.slice(0, 3).map((r) => (
              <GitHubUserAvatar
                key={r.login}
                login={r.login}
                avatarUrl={r.avatarUrl}
                title={r.login}
                className="size-[18px] text-[9px] ring-2 ring-sidebar"
              />
            ))}
          </span>
        )
      }
      summary={summary}
    >
      <div className="space-y-2">
        {item && repo ? (
          <PRReviewersPanel
            item={{ ...item, repoId: repo.id }}
            loading={false}
            repoPath={repo.path}
            onReviewersRequested={() => {}}
            onMutated={props.onReviewersChanged}
          />
        ) : (
          <div className="text-muted-foreground">{summary}</div>
        )}
        {labels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
            <Tag className="size-3 shrink-0 text-muted-foreground" />
            {labels.map((l) => (
              <span
                key={l}
                className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
              >
                {l}
              </span>
            ))}
          </div>
        )}
      </div>
    </PropertyRowShell>
  )
}

export function PullRequestProperties(props: {
  model: Model
  details: GitHubWorkItemDetails | null
  coldChecks: boolean
  unresolvedCommentCount: number
  onReviewersChanged: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { model, details } = props
  const head = details?.item.branchName ?? model.pr?.headRefName ?? model.branch
  const base = details?.item.baseRefName ?? model.pr?.baseRefName ?? null
  const { changedFiles, additions, deletions } = details?.item ?? {}
  const ok = t('pullRequestSidebar.branchCopied', 'Branch copied')
  const err = t('pullRequestSidebar.copyFailed', 'Could not copy')
  return (
    <div className="flex flex-col gap-px px-2 py-1.5">
      {model.activeConflictReview && <ConflictPropertyRow model={model} />}
      <ChecksPropertyRow model={model} coldChecks={props.coldChecks} />
      <ReviewersPropertyRow {...props} />
      {head && (
        <div className="flex min-h-[34px] items-center gap-2.5 px-2 py-1 text-[12px]">
          <span className="flex w-4 shrink-0 items-center justify-center">
            <GitBranch className="size-3.5 text-muted-foreground" />
          </span>
          <button
            type="button"
            title={t('pullRequestSidebar.copyBranch', 'Click to copy branch name')}
            onClick={() => copyText(head, ok, err)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 truncate text-left font-mono text-[11.5px] text-foreground/90 hover:text-foreground"
          >
            <span className="truncate">{head}</span>
            {base && <span className="shrink-0 font-sans text-muted-foreground">→ {base}</span>}
          </button>
          {changedFiles != null && (
            <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-muted-foreground tabular-nums">
              <FileText className="size-3" />
              {changedFiles}
            </span>
          )}
          {(additions != null || deletions != null) && (
            <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
              <span className="text-status-success">+{additions ?? 0}</span>
              <span className="text-destructive">−{deletions ?? 0}</span>
            </span>
          )}
        </div>
      )}
    </div>
  )
}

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
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getGitHubPRReviewerRows } from '../../../../../../shared/github/pull-requests/pr-reviewer-display'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import { buildMergeabilityRecalculationCommands } from './conflict-summary'
import { ChecksPropertyRow } from './pull-request-checks-property-row'
import { copyText } from '../review-data/use-pull-request-sidebar-details'
import type { ChecksPanelActiveContentModel } from './active-content-props'

type Model = Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
type Props = {
  model: Model
  details: GitHubWorkItemDetails | null
  detailsLoading: boolean
  coldChecks: boolean
  unresolvedCommentCount: number
  onReviewersChanged: () => void
}
const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const SHELL_BTN = `flex min-h-[34px] w-full items-center gap-2.5 rounded-md px-2 py-1 text-left text-[12.5px] transition-colors ${FOCUS}`
const BRANCH_BTN = `flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded text-left font-mono text-[11.5px] text-foreground/90 hover:text-foreground ${FOCUS}`
const ICON_SLOT = 'flex w-4 shrink-0 items-center justify-center'
const CHIP = 'rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground'
const AVATAR = 'size-[18px] text-[9px] ring-2 ring-sidebar'
const ACT_BTN = { type: 'button', variant: 'outline', size: 'xs' } as const
const STAT_CLS = 'flex shrink-0 items-center gap-1 text-[11.5px] text-muted-foreground tabular-nums'
const DIFF_CLS = 'flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums'
const NOOP = () => {}

export function PropertyRowShell(props: {
  title?: string
  icon: React.ReactNode
  leading?: React.ReactNode
  summary: React.ReactNode
  expandable?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const can = props.expandable ?? true
  const chev = cn(
    'size-3.5 shrink-0 text-muted-foreground/70 transition-transform',
    open && 'rotate-90'
  )
  const toggle = can ? () => (setOpen(!open), props.onOpenChange?.(!open)) : undefined
  return (
    <div>
      <button
        type="button"
        title={props.title}
        disabled={!can}
        aria-expanded={can ? open : undefined}
        onClick={toggle}
        className={cn(SHELL_BTN, can && 'cursor-pointer hover:bg-accent/40')}
      >
        <span className={ICON_SLOT}>{props.icon}</span>
        {props.leading}
        <span className="min-w-0 flex-1">{props.summary}</span>
        {can && <ChevronRight className={chev} />}
      </button>
      {open && can && <div className="pb-2.5 pl-[34px] pr-2 pt-0.5 text-xs">{props.children}</div>}
    </div>
  )
}

function ConflictPropertyRow({ model }: { model: Model }) {
  const t = useTranslate()
  const cs = model.activeConflictReview?.conflictSummary
  const files = cs?.files ?? []
  const behind = cs?.commitsBehind ?? 0
  const clean = cs?.localMergeState === 'clean'
  const base = model.pr?.baseRefName ?? model.activeReview?.baseRefName ?? 'main'
  const lead = files.length
    ? t('pullRequestSidebar.conflictsInFiles', 'Conflicts in {{count}} files', {
        count: files.length,
        defaultValue_one: 'Conflicts in {{count}} file'
      })
    : t('auto.components.rightSidebar.parentPrChecks.rowSummary.mergeConflicts', 'Merge conflicts')
  const empty =
    model.isRefreshing || model.conflictDetailsRefreshing
      ? t(
          'auto.components.right.sidebar.checks.panel.content.73d0675356',
          'Refreshing conflict details…'
        )
      : clean
        ? t(
            'auto.components.right.sidebar.checks.panel.content.f5bc5c4cf1',
            'The hosting provider reports conflicts, but local Git did not reproduce them. Refresh the review or push the branch to recalculate mergeability.'
          )
        : t(
            'auto.components.right.sidebar.checks.panel.content.ae8a04ef17',
            'Conflict file details are unavailable'
          )
  const cmds = clean
    ? buildMergeabilityRecalculationCommands()
    : `git fetch origin\ngit merge origin/${base}`
  const onCopy = () => copyText(cmds, t('pullRequestSidebar.commandsCopied', 'Commands copied'))
  return (
    <PropertyRowShell
      title={t('auto.components.github.pr.merge.state.7e8bbe3cd7', 'Conflicts')}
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
        {files.length ? (
          files.map((f) => (
            <div key={f} className="break-all font-mono text-[11.5px] text-foreground">
              {f}
            </div>
          ))
        ) : (
          <div className="text-muted-foreground">{empty}</div>
        )}
        {cs?.baseCommit && (
          <div className="font-mono text-[11px] text-muted-foreground">
            {t('pullRequestSidebar.baseCommit', 'base {{sha}}', { sha: cs.baseCommit })}
          </div>
        )}
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          <Button
            {...ACT_BTN}
            disabled={model.isSyncingBranch || !model.activeWorktree?.path}
            onClick={() => void model.handleSyncBranch()}
          >
            <RefreshCw
              className={cn(
                'size-3',
                model.isSyncingBranch && 'animate-spin motion-reduce:animate-none'
              )}
            />
            {t('auto.components.right.sidebar.ChecksPanel.sync.branch', 'Sync Branch')}
          </Button>
          <Button {...ACT_BTN} onClick={onCopy}>
            <Copy className="size-3" />
            {t('auto.components.right.sidebar.checks.panel.content.084c516efb', 'Copy commands')}
          </Button>
        </div>
      </div>
    </PropertyRowShell>
  )
}

function ReviewersPropertyRow(props: Props) {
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
  const ok = decision === 'APPROVED'
  const chg = decision === 'CHANGES_REQUESTED'
  const DIcon = ok ? CircleCheck : CircleX
  const summary =
    ok || chg ? (
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        <DIcon
          className={cn('size-3.5 shrink-0', ok ? 'text-status-success' : 'text-destructive')}
        />
        <span className={cn('truncate text-foreground', chg && 'font-medium')}>
          {ok
            ? t('components.native-chat.notices.autoReviewApproved', 'Approved')
            : t('auto.components.github.pr.merge.state.c606463dc2', 'Changes requested')}
        </span>
        {chg && props.unresolvedCommentCount > 0 && (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            ·{' '}
            {t(
              'auto.components.right.sidebar.checks.panel.content.unresolvedCount',
              '{{count}} unresolved',
              { count: props.unresolvedCommentCount }
            )}
          </span>
        )}
      </span>
    ) : (
      <span className="truncate text-muted-foreground">
        {rows.length || decision === 'REVIEW_REQUIRED'
          ? t('auto.components.sidebar.WorktreeCardHelpers.checksPending', 'Pending')
          : t('pullRequestSidebar.noReviewers', 'No reviewers')}
      </span>
    )
  const src = repo
    ? {
        kind: 'task-source' as const,
        provider: 'github' as const,
        projectId: repo.id,
        repoId: repo.id,
        hostId: getRepoExecutionHostId(repo)
      }
    : null
  return (
    <PropertyRowShell
      title={t('auto.components.PullRequestPage.00d3be6bcd', 'Reviewers')}
      expandable={Boolean((item && repo) || labels.length || props.detailsLoading)}
      icon={<Users className="size-3.5 text-muted-foreground" />}
      leading={
        rows.length > 0 && (
          <span className="flex shrink-0 items-center -space-x-1">
            {rows.slice(0, 3).map(({ login, avatarUrl }) => (
              <GitHubUserAvatar
                key={login}
                login={login}
                avatarUrl={avatarUrl}
                title={login}
                className={AVATAR}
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
            sourceContext={src}
            onReviewersRequested={NOOP}
            onMutated={props.onReviewersChanged}
          />
        ) : props.detailsLoading ? (
          <div className="text-muted-foreground">
            {t('auto.components.PullRequestPage.acbd110867', 'Loading reviewers')}
          </div>
        ) : null}
        {labels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
            <Tag className="size-3 shrink-0 text-muted-foreground" />
            {labels.map((l) => (
              <span key={l} className={CHIP}>
                {l}
              </span>
            ))}
          </div>
        )}
      </div>
    </PropertyRowShell>
  )
}

export function PullRequestProperties(props: Props): React.JSX.Element {
  const t = useTranslate()
  const { model, details } = props
  const head = details?.item.branchName ?? model.pr?.headRefName ?? model.branch
  const base =
    details?.item.baseRefName ?? model.pr?.baseRefName ?? model.activeReview?.baseRefName ?? null
  const { changedFiles, additions, deletions } = details?.item ?? {}
  const copyTitle = t('pullRequestSidebar.copyBranch', 'Click to copy branch name')
  const onCopyBranch = () =>
    head && copyText(head, t('pullRequestSidebar.branchCopied', 'Branch copied'))
  const showChecks =
    !model.activeConflictReview ||
    model.checks.length > 0 ||
    Boolean(model.gitLabPipelineCheck) ||
    props.coldChecks ||
    Boolean(model.checksError && !model.manualRefreshError)
  return (
    <div className="@container flex flex-col gap-px px-2 py-1.5">
      {model.activeConflictReview && <ConflictPropertyRow model={model} />}
      {showChecks && <ChecksPropertyRow model={model} coldChecks={props.coldChecks} />}
      <ReviewersPropertyRow {...props} />
      {head && (
        <div className="flex min-h-[34px] items-center gap-2.5 px-2 py-1 text-[12px]">
          <span className={ICON_SLOT}>
            <GitBranch className="size-3.5 text-muted-foreground" />
          </span>
          <button type="button" title={copyTitle} onClick={onCopyBranch} className={BRANCH_BTN}>
            <span className="min-w-0 truncate">{head}</span>
            {base && (
              <span className="max-w-[45%] shrink-0 truncate font-sans text-muted-foreground">
                → {base}
              </span>
            )}
          </button>
          {changedFiles != null && (
            <span className={STAT_CLS}>
              <FileText className="size-3" />
              {changedFiles}
            </span>
          )}
          {(additions != null || deletions != null) && (
            <span className={DIFF_CLS}>
              <span className="text-status-success">+{additions ?? 0}</span>
              <span className="text-destructive">−{deletions ?? 0}</span>
            </span>
          )}
        </div>
      )}
    </div>
  )
}

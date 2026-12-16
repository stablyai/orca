import React from 'react'
import { Check, Plus, RotateCw, Users, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { EmptyProjectCell } from '@/components/github-project/cells/ProjectCellValueEditors'
import { PRReviewersPanel } from '@/components/pull-request-page/reviewers/panel'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getGitHubPRReviewerRows,
  type GitHubPRReviewerRow
} from '../../../../../../shared/github/pull-requests/pr-reviewer-display'
import type { HostedReviewReviewer } from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  COUNT_PILL,
  COUNT_PILL_STATIC,
  FOCUS_RING,
  PropertyRow,
  useGridAnchoredSurface
} from './pull-request-property-grid'
import { useWrapFit } from './use-wrap-fit'

const BADGE =
  'absolute -right-[3px] -bottom-[3px] flex size-2.5 items-center justify-center rounded-full ring-2 ring-sidebar text-background'
const AVATAR = 'size-[18px] text-3xs'
const NOOP = () => {}

function badge(state: string): React.ReactNode {
  if (state === 'Approved') {
    return (
      <span className={cn(BADGE, 'bg-status-success')}>
        <Check className="size-[7px] stroke-[4]" />
      </span>
    )
  }
  if (state === 'Changes requested') {
    return (
      <span className={cn(BADGE, 'bg-destructive')}>
        <X className="size-[7px] stroke-[4]" />
      </span>
    )
  }
  return state === 'Requested' || state === 'Pending' ? (
    <span className={cn(BADGE, 'bg-sidebar shadow-[inset_0_0_0_1.5px_var(--muted-foreground)]')} />
  ) : (
    <span className={cn(BADGE, 'bg-muted-foreground')} />
  )
}

function reviewerFact(row: GitHubPRReviewerRow, t: Translate): string {
  const login = row.login
  return row.stateLabel === 'Approved'
    ? t('pullRequestSidebar.reviewerApproved', '{{login}} approved', { login })
    : row.stateLabel === 'Changes requested'
      ? t('pullRequestSidebar.reviewerChangesRequested', '{{login}} requested changes', { login })
      : row.stateLabel === 'Requested' || row.stateLabel === 'Pending'
        ? t('pullRequestSidebar.reviewerRequested', 'Review requested from {{login}}', { login })
        : t('pullRequestSidebar.reviewerCommented', '{{login}} commented', { login })
}

function Reviewer({
  row,
  withName,
  onOpen,
  t
}: {
  row: Row
  withName: boolean
  onOpen?: () => void
  t: Translate
}) {
  const fact = reviewerFact(row, t)
  const cls = cn(
    'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md',
    withName ? 'pr-1.5' : 'w-[22px]',
    onOpen && `cursor-pointer ${FOCUS_RING}`,
    onOpen && withName && 'hover:bg-accent/60'
  )
  const content = (
    <>
      <span className="relative inline-flex">
        {row.team ? (
          // A team has no user picture; a login-based avatar would fetch someone else's.
          <span className="inline-flex size-[18px] items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Users className="size-3" />
          </span>
        ) : (
          <GitHubUserAvatar login={row.login} avatarUrl={row.avatarUrl} className={AVATAR} />
        )}
        {badge(row.stateLabel)}
      </span>
      {withName && <span className="truncate text-foreground">{row.login}</span>}
    </>
  )
  const body = onOpen ? (
    <button type="button" aria-label={fact} className={cls} onClick={onOpen}>
      {content}
    </button>
  ) : (
    <span role="img" aria-label={fact} className={cls}>
      {content}
    </span>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>{body}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {fact}
      </TooltipContent>
    </Tooltip>
  )
}

type Row = GitHubPRReviewerRow & { team?: boolean }

/** The snapshot's reviewers as display rows; teams carry their org/slug. */
function snapshotRow(reviewer: HostedReviewReviewer): Row {
  const stateLabel =
    reviewer.state === 'APPROVED'
      ? 'Approved'
      : reviewer.state === 'CHANGES_REQUESTED'
        ? 'Changes requested'
        : reviewer.state === 'COMMENTED'
          ? 'Commented'
          : reviewer.state === 'DISMISSED'
            ? 'Dismissed'
            : 'Requested'
  return reviewer.kind === 'team'
    ? { login: reviewer.combinedSlug, avatarUrl: '', stateLabel, team: true }
    : { login: reviewer.login, avatarUrl: reviewer.avatarUrl, stateLabel }
}

export type InlineReviewersSource = {
  shown: HostedReviewReviewer[]
  canEdit: boolean
  onOpen: () => void
  picker: (close: () => void) => React.ReactNode
}

export function ReviewersPropertyRow(props: {
  review: Pick<HostedReviewInfo, 'state' | 'provider' | 'reviewDecision'>
  repo: Repo | null
  details: GitHubWorkItemDetails | null
  detailsLoading: boolean
  detailsError: string | null
  onRetry: () => void
  onReviewersChanged: () => void
  /** The exact-review snapshot and its editor; without it the details read and dialog editor are used. */
  inline?: InlineReviewersSource
}): React.JSX.Element {
  const t = useTranslate()
  const { review, repo, details, inline } = props
  const item = details?.item
  const rows: Row[] = inline
    ? inline.shown.map(snapshotRow)
    : item
      ? getGitHubPRReviewerRows({
          reviewDecision: item.reviewDecision ?? review.reviewDecision,
          reviewRequests: item.reviewRequests,
          latestReviews: item.latestReviews
        })
      : []
  const canEdit = inline ? inline.canEdit : Boolean(item && repo && review.state !== 'merged')
  const key = `${canEdit ? 1 : 0}:${rows.map((r) => `${r.login}:${r.stateLabel}`).join(',')}`
  const named = useWrapFit(1, key)
  const bare = useWrapFit(1, key)
  const {
    open: surfaceOpen,
    setOpen: setSurfaceOpen,
    setTrigger,
    contentProps: surfaceProps
  } = useGridAnchoredSurface()
  const label = t('auto.components.PullRequestPage.00d3be6bcd', 'Reviewers')
  const addLabel = t('pullRequestSidebar.addReviewers', 'Add reviewers')
  const open = canEdit
    ? () => {
        if (!surfaceOpen) {
          inline?.onOpen()
        }
        setSurfaceOpen(!surfaceOpen)
      }
    : undefined
  let body: React.ReactNode
  if (!item && !inline) {
    body = props.detailsLoading ? (
      <SkeletonBar tone="muted" className="h-3 w-[72px]" />
    ) : props.detailsError ? (
      <>
        <span className="text-muted-foreground">
          {t('pullRequestSidebar.reviewersLoadFailed', "Couldn't load reviewers")}
        </span>
        <Button type="button" variant="ghost" size="xs" onClick={props.onRetry}>
          <RotateCw className="size-3" />
          {t('pullRequestSidebar.retry', 'Retry')}
        </Button>
      </>
    ) : (
      <span className="text-muted-foreground">
        {review.reviewDecision === 'APPROVED'
          ? t('components.native-chat.notices.autoReviewApproved', 'Approved')
          : review.reviewDecision === 'CHANGES_REQUESTED'
            ? t('auto.components.github.pr.merge.state.c606463dc2', 'Changes requested')
            : t('pullRequestSidebar.noReviewers', 'No reviewers')}
      </span>
    )
  } else if (!rows.length) {
    body = canEdit ? (
      <button type="button" className={`cursor-pointer rounded-md ${FOCUS_RING}`} onClick={open}>
        <EmptyProjectCell label={addLabel} />
      </button>
    ) : (
      <span className="text-muted-foreground">
        {t('pullRequestSidebar.noReviewers', 'No reviewers')}
      </span>
    )
  } else {
    // Names show only when everyone fits on one line; otherwise avatars at a fixed pitch, then +N.
    const withNames = named.fit !== null && named.fit >= rows.length + (canEdit ? 1 : 0)
    const roomy = bare.fit ?? rows.length
    const avatarCount =
      roomy >= rows.length + (canEdit ? 1 : 0) ? rows.length : roomy - (canEdit ? 2 : 1)
    const visible = withNames ? rows : rows.slice(0, Math.max(1, avatarCount))
    const extra = rows.length - visible.length
    const plus = canEdit && (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            data-fit-item
            aria-label={addLabel}
            onClick={open}
          >
            <Plus className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {addLabel}
        </TooltipContent>
      </Tooltip>
    )
    const measure = (withName: boolean, ref: React.RefObject<HTMLDivElement | null>) => (
      <div
        ref={ref}
        aria-hidden
        className="pointer-events-none invisible absolute inset-x-0 top-0 flex flex-wrap items-center gap-x-1"
      >
        {rows.map((row) => (
          <span
            key={row.login}
            data-fit-item
            className={cn('inline-flex h-6 items-center gap-1.5', withName ? 'pr-1.5' : 'w-[22px]')}
          >
            {withName && <span className="inline-block size-[18px]" />}
            {withName && <span>{row.login}</span>}
          </span>
        ))}
        {canEdit && <span data-fit-item className="inline-block size-6" />}
      </div>
    )
    body = (
      <>
        {measure(true, named.measureRef)}
        {measure(false, bare.measureRef)}
        {visible.map((row) => (
          <Reviewer key={row.login} row={row} withName={withNames} onOpen={open} t={t} />
        ))}
        {extra > 0 &&
          (open ? (
            <button type="button" className={COUNT_PILL} onClick={open}>
              +{extra}
            </button>
          ) : (
            <span
              className={COUNT_PILL_STATIC}
              title={rows
                .slice(visible.length)
                .map((r) => reviewerFact(r, t))
                .join(', ')}
            >
              +{extra}
            </span>
          ))}
        {plus}
      </>
    )
  }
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
    <PropertyRow icon={<Users />} label={label}>
      <Popover
        open={surfaceOpen}
        onOpenChange={(next) => {
          if (next) {
            inline?.onOpen()
          }
          setSurfaceOpen(next)
        }}
      >
        <PopoverAnchor asChild>
          <span
            ref={setTrigger}
            className="relative flex min-w-0 flex-1 flex-wrap items-center gap-x-1"
          >
            {body}
          </span>
        </PopoverAnchor>
        {canEdit && inline && (
          <PopoverContent {...surfaceProps}>
            {inline.picker(() => setSurfaceOpen(false))}
          </PopoverContent>
        )}
        {canEdit && !inline && item && repo && (
          <PopoverContent {...surfaceProps}>
            <div className="p-3 text-xs">
              <PRReviewersPanel
                item={{ ...item, repoId: repo.id }}
                loading={false}
                repoPath={repo.path}
                sourceContext={src}
                onReviewersRequested={NOOP}
                onMutated={props.onReviewersChanged}
              />
            </div>
          </PopoverContent>
        )}
      </Popover>
    </PropertyRow>
  )
}
